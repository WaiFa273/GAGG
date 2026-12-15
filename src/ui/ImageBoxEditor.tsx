import { useRef } from 'react';

export function ImageBoxEditor({
  src,
  box,
  onChange,
}: {
  src: string;
  box: number[];
  onChange: (b: number[]) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ mode: 'move' | 'resize'; x: number; y: number; box: number[] } | null>(null);

  function down(e: React.PointerEvent, mode: 'move' | 'resize') {
    e.stopPropagation();
    (e.target as Element).setPointerCapture(e.pointerId);
    dragRef.current = { mode, x: e.clientX, y: e.clientY, box: [...box] };
  }

  function move(e: React.PointerEvent) {
    const d = dragRef.current;
    if (!d) return;
    const r = ref.current!.getBoundingClientRect();
    const dx = (e.clientX - d.x) / r.width;
    const dy = (e.clientY - d.y) / r.height;
    let [x, y, w, h] = d.box;
    if (d.mode === 'move') {
      x = Math.max(0, Math.min(1 - w, x + dx));
      y = Math.max(0, Math.min(1 - h, y + dy));
    } else {
      w = Math.max(0.05, Math.min(1 - x, w + dx));
      h = Math.max(0.05, Math.min(1 - y, h + dy));
    }
    onChange([+x.toFixed(3), +y.toFixed(3), +w.toFixed(3), +h.toFixed(3)]);
  }

  function up() {
    dragRef.current = null;
  }

  return (
    <div className="imgbox" ref={ref} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <img src={src} alt="原图" draggable={false} />
      <div
        className="imgbox-frame"
        style={{
          left: `${box[0] * 100}%`,
          top: `${box[1] * 100}%`,
          width: `${box[2] * 100}%`,
          height: `${box[3] * 100}%`,
        }}
        onPointerDown={(e) => down(e, 'move')}
      >
        <span className="imgbox-handle" onPointerDown={(e) => down(e, 'resize')} />
      </div>
    </div>
  );
}
