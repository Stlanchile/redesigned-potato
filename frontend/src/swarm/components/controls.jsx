import { useEffect, useState } from 'react';
import { GlassButton } from '@/components/liquid-glass/glass-button';
import { Icon } from './Icon';

export function useFullscreen(target) {
  const [active, setActive] = useState(false);
  useEffect(() => {
    function update() {
      setActive(document.fullscreenElement === target.current);
    }
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, [target]);
  function toggle() {
    const operation = active ? document.exitFullscreen() : target.current?.requestFullscreen?.();
    operation?.catch(() => {});
  }
  return { active, toggle };
}

export function FullscreenButton({ target, label }) {
  const { active, toggle } = useFullscreen(target);
  const name = active ? '退出' + label + '全屏' : label + '全屏';
  return (
    <GlassButton material="tinted" size="sm" pull={false} className="rw-square bg-white"
      aria-label={name} title={name} onClick={toggle} disabled={!document.fullscreenEnabled}>
      <Icon name={active ? 'collapse' : 'expand'} />
    </GlassButton>
  );
}
