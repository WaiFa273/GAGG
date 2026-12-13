import { useEffect, useMemo, useState } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { getImageUrl } from '../core/assets';

interface Props {
  text: string;
  packId: string;
  className?: string;
}

type Piece =
  | { kind: 'text'; v: string }
  | { kind: 'math'; v: string; display: boolean }
  | { kind: 'img'; v: string };

const TOKEN = /(!\[[^\]]*\]\([^)]+\)|\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/g;

function parse(text: string): Piece[] {
  const out: Piece[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ kind: 'text', v: text.slice(last, i) });
    const tok = m[0];
    if (tok.startsWith('![')) {
      const src = tok.match(/\(([^)]+)\)/)?.[1] ?? '';
      out.push({ kind: 'img', v: src });
    } else if (tok.startsWith('$$')) {
      out.push({ kind: 'math', v: tok.slice(2, -2), display: true });
    } else {
      out.push({ kind: 'math', v: tok.slice(1, -1), display: false });
    }
    last = i + tok.length;
  }
  if (last < text.length) out.push({ kind: 'text', v: text.slice(last) });
  return out;
}

/** 块级公式前后紧邻的空白会被 KaTeX 自己的 margin 顶成大片空行，这里吃掉 */
function normalize(pieces: Piece[]): Piece[] {
  const out: Piece[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (!p) continue;
    if (p.kind === 'math' && p.display) {
      const prev = out[out.length - 1];
      if (prev && prev.kind === 'text') {
        prev.v = prev.v.replace(/\s+$/, '');
        if (!prev.v) out.pop();
      }
      out.push(p);
      const next = pieces[i + 1];
      if (next && next.kind === 'text') next.v = next.v.replace(/^\s+/, '');
    } else if (p.kind === 'text' && !p.v) {
      continue;
    } else {
      out.push(p);
    }
  }
  return out;
}

function MathSpan({ tex, display }: { tex: string; display: boolean }) {
  const html = useMemo(() => {
    try {
      return katex.renderToString(tex, {
        displayMode: display,
        throwOnError: false,
        strict: false,
        trust: true,
      });
    } catch {
      return tex;
    }
  }, [tex, display]);
  return <span className={display ? 'math-block' : 'math-inline'} dangerouslySetInnerHTML={{ __html: html }} />;
}

function PackImage({ packId, src }: { packId: string; src: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [zoom, setZoom] = useState(false);

  useEffect(() => {
    let alive = true;
    getImageUrl(packId, src).then((u) => {
      if (alive) setUrl(u);
    });
    return () => {
      alive = false;
    };
  }, [packId, src]);

  if (!url) return <span className="img-missing">[图片 {src}]</span>;

  return (
    <>
      <img className="q-img" src={url} alt="" onClick={() => setZoom(true)} />
      {zoom && (
        <div className="img-zoom" onClick={() => setZoom(false)}>
          <img src={url} alt="" />
        </div>
      )}
    </>
  );
}

export function RichText({ text, packId, className }: Props) {
  const pieces = useMemo(() => normalize(parse(text)), [text]);
  return (
    <div className={className}>
      {pieces.map((p, i) => {
        if (p.kind === 'text') return <span key={i} style={{ whiteSpace: 'pre-wrap' }}>{p.v}</span>;
        if (p.kind === 'math') return <MathSpan key={i} tex={p.v} display={p.display} />;
        return <PackImage key={i} packId={packId} src={p.v} />;
      })}
    </div>
  );
}
