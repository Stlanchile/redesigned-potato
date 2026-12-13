"""Server-only multimodal chat-completions adapter."""

import base64
import json
import random
import time
from contextlib import ExitStack
from http.client import HTTPException
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, build_opener

from incident_agents.contracts import ContractError, validate
from roadwatch_config import load
from roadwatch_config.provider import allowed, transport_error
from roadwatch_rag.embeddings import NoRedirect

from .history import permitted, strip_history
from .knowledge import KnowledgeDenied


def dispatch_body(payload, release):
    # http.client requests the next block after sendall, before reading response headers.
    yield payload
    release()


class ModelError(RuntimeError):
    def __init__(self, category, message=None):
        self.category = category
        super().__init__(message or category)


class Multimodal:
    def __init__(self, agent, audit, opener=None, settings=None, project=None):
        self.project = project
        self.settings = config = settings or load()
        self.model = config['model.' + agent + '_model'].strip()
        self.url = config['model.base_url'].rstrip('/')
        try:
            parsed = urlsplit(self.url)
            _ = parsed.port  # Validate an explicit port before constructing a request.
        except ValueError:
            raise ModelError('configuration_error') from None
        if (
            config['model.provider'] != 'openai_compatible'
            or (parsed.hostname == 'api.openai.com' and not config['model.api_key'])
            or not self.model
            or parsed.scheme not in ('http', 'https')
            or not parsed.hostname
            or parsed.username is not None
            or parsed.query
            or parsed.fragment
        ):
            raise ModelError('configuration_error', '模型服务未配置或配置无效')
        self.audit = audit
        self.open = opener or build_opener(NoRedirect()).open
        self.retries = config['model.max_retries']
        self.timeout = config['model.timeout_seconds']

    def __call__(self, instructions, inputs, schema, images):
        config = self.settings
        parts = [{'type': 'text'}]
        if not allowed(config, 'model'):
            raise ModelError('data_policy_denied')
        if sum(len(i.data) for i in images.values()) > config['model.max_image_bytes']:
            raise ModelError('execution_budget_exceeded')
        for key, image in images.items():
            data = base64.b64encode(image.data).decode('ascii')
            parts.extend(
                [
                    {'type': 'text', 'text': 'evidence_id=' + key},
                    {'type': 'image_url', 'image_url': {'url': f'data:{image.mime_type};base64,{data}'}},
                ]
            )
        body = {
            'model': self.model,
            config['model.output_token_parameter']: config['model.max_output_tokens'],
            'messages': [
                {'role': 'system', 'content': instructions},
                {'role': 'user', 'content': parts},
            ],
            'response_format': {
                'type': 'json_schema',
                'json_schema': {'name': 'roadwatch_result', 'strict': True, 'schema': schema},
            },
        }
        if config['model.structured_output'] == 'json_object':
            body['response_format'] = {'type': 'json_object'}
            body['messages'][0]['content'] += '\nReturn a JSON object conforming to: ' + json.dumps(
                schema
            )
        headers = {'Content-Type': 'application/json'}
        if key := config['model.api_key']:
            headers['Authorization'] = 'Bearer ' + key
        retry_reason = None
        for attempt in range(1, self.retries + 2):
            if not self.project and (inputs.get('knowledge') or inputs.get('latest_message', {}).get('excerpts')):
                raise ModelError('knowledge_transmission_denied')
            meta = {'provider': 'openai_compatible', 'model': self.model, 'attempt': attempt}
            remaining = self.audit('started', {**meta, 'retry_reason': retry_reason})
            timeout = min(self.timeout, remaining) if type(remaining) in (float, int) else self.timeout
            start = time.monotonic()
            usage = {}
            retry_after = 0
            try:
                with ExitStack() as dispatch:
                    safe = dispatch.enter_context(self.project(inputs)) if self.project else inputs
                    if self.url != config['model.base_url'].rstrip('/') or not allowed(config, 'model'):
                        raise ModelError('data_policy_denied')
                    if not self.project or not permitted(config, self.url):
                        safe = strip_history(safe)
                    parts[0]['text'] = json.dumps(safe, ensure_ascii=False)
                    payload = json.dumps(body).encode()
                    if self.project:
                        headers['Content-Length'] = str(len(payload))
                        payload = dispatch_body(payload, dispatch.close)
                    request = Request(self.url + '/chat/completions', payload, headers)
                    response = self.open(request, timeout=timeout)
                with response as opened:
                    raw = opened.read(1_000_001)
                if len(raw) > 1_000_000:
                    raise ModelError('invalid_response')
                result = json.loads(raw)
                reported = result.get('usage') or {}
                usage = {
                    k: reported[k]
                    for k in ('prompt_tokens', 'completion_tokens', 'total_tokens')
                    if type(reported.get(k)) is int and reported[k] >= 0
                }
                choice = result['choices'][0]
                message = choice['message']
                if message.get('refusal') or choice.get('finish_reason', 'stop') != 'stop':
                    raise ModelError('invalid_response')
                value = json.loads(message['content'])
                validate(schema, value)
                error = None
            except HTTPError as exc:
                error = transport_error(exc)
                try:
                    retry_after = int((exc.headers or {}).get('Retry-After', 0))
                except ValueError:
                    pass
                # Classify known capability errors without retaining provider prose.
                try:
                    detail = json.loads(exc.read(8192) or b'{}').get('error', {})
                    if detail.get('code') == 'model_not_found':
                        error = 'model_not_found'
                    if exc.code in (400, 422) and detail.get('param') in (
                        'response_format',
                        'json_schema',
                    ):
                        error = 'unsupported_capability'
                except (OSError, HTTPException, TypeError, ValueError, AttributeError):
                    pass
                finally:
                    exc.close()
            except (URLError, TimeoutError, HTTPException, OSError) as exc:
                error = transport_error(exc)
            except KnowledgeDenied as exc:
                self.audit('failed', {**meta, 'reason': exc.category,
                                      'duration_ms': round((time.monotonic() - start) * 1000)})
                raise
            except ContractError:
                error = 'schema_validation_error'
            except ModelError as exc:
                error = exc.category
            except (ValueError, TypeError, IndexError, KeyError, AttributeError, RecursionError):
                error = 'invalid_response'
            meta.update(
                duration_ms=round((time.monotonic() - start) * 1000),
                usage=usage or None,
                schema_validation='passed'
                if error is None
                else 'failed'
                if error == 'schema_validation_error'
                else 'not_validated',
            )
            if error is None:
                self.audit('completed', meta)
                return value
            self.audit('failed', {**meta, 'reason': error})
            if (
                error
                not in ('connection_error', 'request_timeout', 'rate_limit', 'provider_unavailable')
                or attempt > self.retries
                or retry_after > 8
            ):
                raise ModelError(
                    error, '模型输出未通过契约校验' if error == 'schema_validation_error' else error
                )
            retry_reason = error
            time.sleep(max(retry_after, random.uniform(0, min(8, 0.25 * 2 ** (attempt - 1)))))
