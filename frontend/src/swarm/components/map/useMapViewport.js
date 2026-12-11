import { useLayoutEffect, useRef } from 'react';

const minZoom = .64;
const maxZoom = 3.3;
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

function center(view) {
  return { x: view.width / 2, y: view.height / 2 };
}

function zoomAt(view, scale, anchor) {
  const factor = scale / view.scale;
  return { ...view, scale, x: anchor.x - (anchor.x - view.x) * factor, y: anchor.y - (anchor.y - view.y) * factor };
}

function focusView(view, scene, request) {
  const scale = request.scale ?? 1;
  const [x, y] = request.point ?? scene.bounds.map(value => value / 2);
  const anchor = request.anchor ?? {
    x: view.width / 2,
    y: view.height * (.18 + .64 * y / scene.bounds[1]),
  };
  const fit = view.fit * scale;
  return { ...view, scale, x: anchor.x - x * fit, y: anchor.y - y * fit };
}

function keepInReach(view, scene) {
  const scale = view.scale * view.fit;
  return {
    ...view,
    x: clamp(view.x, view.width * .16 - scene.bounds[0] * scale, view.width * .84),
    y: clamp(view.y, view.height * .16 - scene.bounds[1] * scale, view.height * .84),
  };
}

export function useMapViewport({ scene, request, onSemanticZoom, onManual, onOverview }) {
  const svg = useRef(null);
  const group = useRef(null);
  const view = useRef(null);
  const desired = useRef(null);
  const animation = useRef(0);
  const pointers = useRef(new Map());
  const gesture = useRef(null);
  const suppressClick = useRef(false);
  const zoomLockedUntil = useRef(0);
  const lastRequest = useRef(null);

  function paint(next) {
    view.current = keepInReach(next, scene);
    const { x, y, fit, scale } = view.current;
    const element = group.current;
    const actualScale = fit * scale;
    element.style.transform = `translate(${x}px, ${y}px) scale(${actualScale})`;
    element.style.setProperty('--map-inverse', 1 / actualScale);
    svg.current.dataset.dense = String(scale > 1.34);
  }

  function stop() {
    cancelAnimationFrame(animation.current);
    animation.current = 0;
    desired.current = null;
  }

  function animate(target, duration = 270) {
    stop();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      paint(target);
      return;
    }
    const start = view.current;
    const started = performance.now();
    desired.current = target;
    function frame(now) {
      const t = 1 - (1 - clamp((now - started) / duration, 0, 1)) ** 3;
      paint({
        ...target,
        x: start.x + (target.x - start.x) * t,
        y: start.y + (target.y - start.y) * t,
        scale: start.scale + (target.scale - start.scale) * t,
      });
      if (t < 1) animation.current = requestAnimationFrame(frame);
      else stop();
    }
    animation.current = requestAnimationFrame(frame);
  }

  useLayoutEffect(() => {
    const element = svg.current;
    function size() {
      const { clientWidth: width, clientHeight: height } = element;
      if (!width || !height) return;
      const fit = Math.min(width / scene.bounds[0], height / scene.bounds[1]);
      const prior = view.current;
      if (prior?.scene === scene.id && prior.width === width && prior.height === height) return;
      stop();
      const next = { width, height, fit, scene: scene.id };
      if (prior?.scene !== scene.id) paint(focusView(next, scene, request));
      else {
        const ratio = fit / prior.fit;
        paint({ ...next, scale: prior.scale, x: width / 2 - (prior.width / 2 - prior.x) * ratio,
          y: height / 2 - (prior.height / 2 - prior.y) * ratio });
      }
    }
    size();
    const observer = new ResizeObserver(size);
    observer.observe(element);
    return () => {
      observer.disconnect();
      stop();
      pointers.current.clear();
      gesture.current = null;
      svg.current?.removeAttribute('data-moving');
    };
  }, [scene]);

  useLayoutEffect(() => {
    const previous = lastRequest.current;
    lastRequest.current = { scene, request };
    if (previous?.scene === scene && previous.request !== request && view.current) {
      animate(focusView(view.current, scene, request));
    }
  }, [scene, request]);

  function zoomBy(factor, anchor, duration = 0) {
    const current = (duration && desired.current) || view.current;
    if (!current) return;
    const scale = clamp(current.scale * factor, minZoom, maxZoom);
    const origin = anchor ?? center(current);
    const actualScale = current.fit * current.scale;
    const position = [(origin.x - current.x) / actualScale, (origin.y - current.y) / actualScale];
    onManual();
    if (performance.now() > zoomLockedUntil.current && onSemanticZoom(scale, position, origin)) {
      stop();
      zoomLockedUntil.current = performance.now() + 280;
      return;
    }
    const target = zoomAt(current, scale, origin);
    if (duration) animate(target, duration);
    else {
      stop();
      paint(target);
    }
  }

  function pointerAt(event) {
    const rect = svg.current.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  useLayoutEffect(() => {
    const element = svg.current;
    function wheel(event) {
      if (!view.current) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.current.height : 1;
      if (!event.ctrlKey && (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))) {
        stop();
        onManual();
        const x = event.deltaX || (event.shiftKey ? event.deltaY : 0);
        paint({ ...view.current, x: view.current.x - x * unit, y: view.current.y - (event.shiftKey ? 0 : event.deltaY * unit) });
      } else {
        zoomBy(Math.exp(-clamp(event.deltaY * unit, -170, 170) * .003), pointerAt(event), 105);
      }
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  });

  function down(event) {
    if (event.button !== 0 || !view.current || pointers.current.size === 2) return;
    stop();
    pointers.current.set(event.pointerId, pointerAt(event));
    if (pointers.current.size === 1) {
      suppressClick.current = false;
      gesture.current = { start: pointerAt(event), view: view.current, moved: false };
    } else {
      suppressClick.current = true;
      onManual();
      for (const id of pointers.current.keys()) svg.current.setPointerCapture(id);
    }
  }

  function move(event) {
    if (!pointers.current.has(event.pointerId)) return;
    const from = pointers.current.get(event.pointerId);
    const next = pointerAt(event);
    pointers.current.set(event.pointerId, next);
    if (pointers.current.size === 2) {
      const other = [...pointers.current.entries()].find(([id]) => id !== event.pointerId)[1];
      const distance = Math.hypot(from.x - other.x, from.y - other.y);
      if (distance > 0) {
        const factor = Math.hypot(next.x - other.x, next.y - other.y) / distance;
        const oldAnchor = { x: (other.x + from.x) / 2, y: (other.y + from.y) / 2 };
        const before = view.current;
        zoomBy(factor, oldAnchor);
        if (view.current !== before) paint({ ...view.current, x: view.current.x + (next.x - from.x) / 2,
          y: view.current.y + (next.y - from.y) / 2 });
      }
      return;
    }
    const current = gesture.current;
    if (!current) return;
    const dx = next.x - current.start.x, dy = next.y - current.start.y;
    if (!current.moved && Math.hypot(dx, dy) < 4) return;
    if (!current.moved) {
      current.moved = true;
      suppressClick.current = true;
      svg.current.dataset.moving = 'true';
      svg.current.setPointerCapture(event.pointerId);
      onManual();
    }
    paint({ ...current.view, x: current.view.x + dx, y: current.view.y + dy });
  }

  function end(event) {
    if (!pointers.current.delete(event.pointerId)) return;
    const remaining = pointers.current.values().next().value;
    gesture.current = remaining ? { start: remaining, view: view.current, moved: true } : null;
    if (!remaining) svg.current.removeAttribute('data-moving');
  }

  function leave(event) {
    if (!svg.current.hasPointerCapture(event.pointerId)) end(event);
  }

  function key(event) {
    if (event.target !== svg.current || !view.current) return;
    if (event.key === 'Home') {
      event.preventDefault();
      onOverview();
      return;
    }
    if (['+', '=', '-'].includes(event.key)) {
      event.preventDefault();
      zoomBy(event.key === '-' ? .77 : 1.3, undefined, 270);
      return;
    }
    const offset = { ArrowLeft: [32, 0], ArrowRight: [-32, 0], ArrowUp: [0, 32], ArrowDown: [0, -32] }[event.key];
    if (!offset) return;
    event.preventDefault();
    stop();
    onManual();
    paint({ ...view.current, x: view.current.x + offset[0], y: view.current.y + offset[1] });
  }

  function clickCapture(event) {
    if (!suppressClick.current || !event.detail) return;
    suppressClick.current = false;
    event.stopPropagation();
  }

  return {
    svg, group, zoomBy,
    bounds: () => view.current,
    handlers: {
      onPointerDown: down, onPointerMove: move, onPointerUp: end, onPointerCancel: end,
      onLostPointerCapture: end, onPointerLeave: leave, onKeyDown: key, onClickCapture: clickCapture,
    },
  };
}
