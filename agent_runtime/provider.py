"""Server-only multimodal chat-completions adapter."""

import base64
import json
import os
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, build_opener

from incident_agents.contracts import ContractError, validate
from roadwatch_rag.embeddings import NoRedirect


class ModelError(RuntimeError):
    pass


def integer(name, default, minimum, maximum):
    value = int(os.environ.get('SWARM_' + name, default))
    if not minimum <= value <= maximum:
        raise ValueError('Invalid SWARM_' + name)
    return value


class Multimodal:
    def __init__(self, agent, audit, opener=None):
        self.model = os.getenv('SWARM_' + agent.upper() + '_MODEL', '').strip()
        self.url = os.getenv('SWARM_MODEL_BASE_URL', '').rstrip('/')
        parsed = urlsplit(self.url)
        if (
            os.getenv('SWARM_MODEL_PROVIDER', 'openai_compatible') != 'openai_compatible'
            or not self.model
            or parsed.scheme not in ('http', 'https')
            or not parsed.hostname
            or parsed.username is not None
            or parsed.query
            or parsed.fragment
        ):
            raise ModelError('模型服务未配置或配置无效')
        self.audit = audit
        self.open = opener or build_opener(NoRedirect()).open
        self.retries = integer('MODEL_MAX_RETRIES', 2, 0, 5)
        self.timeout = integer('MODEL_TIMEOUT_SECONDS', 60, 1, 300)

    def __call__(self, instructions, inputs, schema, images):
        parts = [{'type': 'text', 'text': json.dumps(inputs, ensure_ascii=False)}]
        if images and os.getenv('SWARM_ALLOW_EXTERNAL_EVIDENCE_UPLOAD', 'false').lower() != 'true':
            raise ModelError('部署配置未授权发送现场图像')
        if sum(len(i.data) for i in images.values()) > integer('MAX_IMAGE_BYTES', 8000000, 1, 32000000):
            raise ModelError('图像超出上传预算')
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
            'messages': [{'role': 'system', 'content': instructions}, {'role': 'user', 'content': parts}],
            'response_format': {
                'type': 'json_schema',
                'json_schema': {'name': 'roadwatch_result', 'strict': True, 'schema': schema},
            },
        }
        headers = {'Content-Type': 'application/json'}
        if key := os.getenv('SWARM_MODEL_API_KEY'):
            headers['Authorization'] = 'Bearer ' + key
        request = Request(self.url + '/chat/completions', json.dumps(body).encode(), headers)
        for attempt in range(self.retries + 1):
            self.audit('started', {'model': self.model, 'attempt': attempt + 1})
            try:
                with self.open(request, timeout=self.timeout) as response:
                    raw = response.read(1_000_001)
                if len(raw) > 1_000_000:
                    raise ModelError('模型响应过大')
                result = json.loads(raw)
                value = json.loads(result['choices'][0]['message']['content'])
                validate(schema, value)
                usage = {k: v for k, v in (result.get('usage') or {}).items() if type(v) is int}
                self.audit('completed', {'model': self.model, 'usage': usage})
                return value
            except HTTPError as exc:
                exc.close()
                reason = f'模型 HTTP {exc.code}'
                transient = exc.code in (408, 429, 500, 502, 503, 504)
            except (URLError, TimeoutError, OSError):
                reason, transient = '模型连接失败或超时', True
            except (ValueError, TypeError, KeyError, IndexError, AttributeError, ModelError) as exc:
                reason, transient = (
                    ('模型输出未通过契约校验' if isinstance(exc, ContractError) else '模型响应无效'),
                    False,
                )
            self.audit('failed', {'model': self.model, 'reason': reason})
            if not transient or attempt == self.retries:
                raise ModelError(reason)
