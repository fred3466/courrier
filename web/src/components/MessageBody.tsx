/** Corps d'un message : HTML dans un cadre isolé sans scripts, ou texte avec citation repliée. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/** Document du cadre : aucune exécution de script, images distantes selon le choix de l'utilisateur. */
function buildSrcDoc(html: string, allowImages: boolean, dark: boolean): string {
  const ink = dark ? '#e9edf2' : '#1c2530';
  const paper = dark ? '#171d25' : '#fff';
  const imgSrc = allowImages ? 'data: cid: https: http:' : 'data: cid:';
  return (
    '<!doctype html><html lang="fr"><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${imgSrc}; style-src 'unsafe-inline'; font-src data:">` +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><base target="_blank">' +
    '<style>html,body{margin:0;padding:0}body{padding:4px 16px 12px;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:' +
    `${ink};background:${paper};color-scheme:${dark ? 'dark' : 'light'};` +
    'overflow-wrap:anywhere}' +
    'img{max-width:100%;height:auto}table{max-width:100%}' +
    `a{color:${dark ? '#8fb4ff' : '#1d4ed8'}}blockquote{margin:8px 0;padding-left:10px;border-left:3px solid ${dark ? '#3b4654' : '#d7dde5'};color:${dark ? '#b3bcc8' : '#5d6875'}}</style>` +
    `</head><body>${html}</body></html>`
  );
}

/** Un courrier qui fixe ses propres couleurs garde son papier blanc ; les autres suivent le thème sombre. */
function hasOwnColors(html: string): boolean {
  return /bgcolor|background|[\s;"'{]color\s*[:=]/i.test(html);
}

function useDarkTheme(): boolean {
  const read = () => document.documentElement.dataset['theme'] === 'dark';
  const [dark, setDark] = useState(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setDark(read()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

function HtmlFrame({ html, allowImages }: { html: string; allowImages: boolean }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(140);
  const [opaque, setOpaque] = useState(false);
  const dark = useDarkTheme() && !hasOwnColors(html);
  const srcDoc = useMemo(() => buildSrcDoc(html, allowImages, dark), [html, allowImages, dark]);

  const measure = useCallback(() => {
    try {
      const doc = ref.current?.contentDocument;
      if (!doc || !doc.body) {
        setOpaque(true);
        return;
      }
      const next = Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight);
      if (next > 0) setHeight(Math.min(next, 30_000));
    } catch {
      // Cadre inaccessible (page hôte en bac à sable strict) : hauteur fixe, défilement interne.
      setOpaque(true);
    }
  }, []);

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    let observer: ResizeObserver | null = null;
    const onLoad = () => {
      measure();
      try {
        const body = frame.contentDocument?.body;
        if (body && typeof ResizeObserver !== 'undefined') {
          observer?.disconnect();
          observer = new ResizeObserver(measure);
          observer.observe(body);
        }
      } catch {
        // Voir ci-dessus.
      }
    };
    frame.addEventListener('load', onLoad);
    onLoad();
    return () => {
      frame.removeEventListener('load', onLoad);
      observer?.disconnect();
    };
  }, [measure, srcDoc]);

  return (
    <iframe
      ref={ref}
      className={`mail-frame${opaque ? ' is-opaque' : ''}`}
      title="Contenu du message"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      style={{ height: opaque ? 420 : height }}
    />
  );
}

/** Sépare le texte écrit de la citation du message précédent. */
export function splitQuote(text: string): { main: string; quote: string } {
  const lines = text.split('\n');
  let cut = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (/^-{5,} Message transféré -{5,}$/.test(line.trim())) {
      cut = i;
      break;
    }
    if (line.startsWith('>')) {
      cut = i;
      // L'attribution (« Le …, X a écrit : ») fait partie de la citation.
      const before = (lines[i - 1] ?? '').trim();
      if (i > 0 && /(a écrit|wrote)\s*:$/.test(before)) cut = i - 1;
      break;
    }
  }
  return { main: lines.slice(0, cut).join('\n').trimEnd(), quote: lines.slice(cut).join('\n').trim() };
}

function TextBody({ text }: { text: string }) {
  const { main, quote } = useMemo(() => splitQuote(text), [text]);
  const [open, setOpen] = useState(false);
  return (
    <div className="mail-text">
      {main ? <p>{main}</p> : null}
      {quote ? (
        <>
          <button type="button" className="quote-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? 'Masquer la citation' : 'Afficher la citation'}
          </button>
          {open ? <blockquote>{quote}</blockquote> : null}
        </>
      ) : null}
    </div>
  );
}

export function MessageBody(props: { html?: string; text?: string; allowImages: boolean }) {
  if (props.html) return <HtmlFrame html={props.html} allowImages={props.allowImages} />;
  if (props.text && props.text.trim()) return <TextBody text={props.text} />;
  return <p className="mail-empty">Ce message n'a pas de contenu.</p>;
}
