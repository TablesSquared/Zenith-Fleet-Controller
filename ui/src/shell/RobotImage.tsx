/// <reference types="vite/client" />
import type { App } from '../core/app';
import { useLive } from '../core/hooks';
import generic from './generic.svg';

export function RobotImage({ app, id, className = '' }: { app: App; id: string; className?: string }) {
  const v = useLive(() => {
    const r = app.api.robots.get().get(id);
    return { url: app.images.get().get(r?.info?.images.side ?? '') ?? null, online: !!r?.online };
  }, [app.api.robots, app.images]);
  return (
    <span className={`robot-image${v.online ? '' : ' off'} ${className}`}>
      {/* [cheesecake] bundled drawing: the agent may be offline */}
      <img src={v.url ?? generic} alt="" draggable={false} />
    </span>
  );
}
