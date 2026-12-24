/** Assainissement du HTML des courriers (ARCHITECTURE §10). Affiché ensuite dans un iframe sans scripts. */
import sanitizeHtml from 'sanitize-html';

export interface SanitizeOptions {
  /** Laisse passer les images distantes (demande explicite de l'utilisateur). */
  allowRemoteImages: boolean;
  /** Traduit une image incluse (« cid: ») en URL affichable ; undefined = image retirée. */
  resolveCid?: (contentId: string) => string | undefined;
}

export interface SanitizedHtml {
  html: string;
  /** Vrai si au moins une image distante a été bloquée. */
  blockedRemoteImages: boolean;
}

const REMOTE = /^(?:https?:)?\/\//i;
const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif);base64,/i;

/**
 * Nettoie une feuille de style ou un attribut style.
 * Les échappements CSS (« u\72l( ») servent à contourner les filtres : ils sont décodés d'abord.
 */
function cleanCss(css: string, opts: SanitizeOptions, onBlocked: () => void): string {
  let out = css
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_all, hex: string) => {
      const code = parseInt(hex, 16);
      return code >= 0x20 && code < 0xd800 ? String.fromCharCode(code) : '';
    })
    .replace(/\\/g, '')
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '')
    .replace(/<!--|-->/g, '')
    .replace(/<\/?[a-z][^>]*>?/gi, '')
    .replace(/@(?:import|charset|namespace|font-face)\b[^;{]*(?:;|\{[^}]*\}|$)/gi, '')
    .replace(/(?:expression|image-set|-webkit-image-set|element|cross-fade)\s*\(/gi, 'none(')
    .replace(/(?:behavior|-moz-binding)\s*:[^;}]*/gi, '');
  out = out.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi, (_all, a?: string, b?: string, c?: string) => {
    const url = (a ?? b ?? c ?? '').trim();
    if (SAFE_DATA_IMAGE.test(url)) return `url("${url.replace(/["\r\n]/g, '')}")`;
    if (/^cid:/i.test(url)) {
      const resolved = opts.resolveCid?.(url.slice(4));
      return resolved ? `url("${resolved}")` : 'none';
    }
    if (REMOTE.test(url)) {
      if (opts.allowRemoteImages) return `url("${url.replace(/["\r\n\s()]/g, encodeURIComponent)}")`;
      onBlocked();
    }
    return 'none';
  });
  // Un « url( » mal formé qui aurait échappé au motif ci-dessus.
  if (!opts.allowRemoteImages) out = out.replace(/url\(\s*(?!["']?(?:data:image|\/api\/))/gi, 'none(');
  return out.trim();
}

const ALLOWED_TAGS = [
  'a', 'abbr', 'address', 'article', 'aside', 'b', 'bdi', 'bdo', 'big', 'blockquote', 'br', 'caption', 'center', 'cite', 'code', 'col', 'colgroup',
  'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'font', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr',
  'i', 'img', 'ins', 'kbd', 'li', 'main', 'mark', 'nav', 'ol', 'p', 'pre', 'q', 's', 'samp', 'section', 'small', 'span', 'strike', 'strong', 'sub',
  'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'time', 'tr', 'tt', 'u', 'ul', 'var', 'wbr',
];

const COMMON_ATTRS = ['style', 'class', 'dir', 'lang', 'title', 'align', 'valign', 'width', 'height', 'bgcolor', 'role', 'aria-label', 'aria-hidden'];

export function sanitizeMailHtml(source: string, opts: SanitizeOptions): SanitizedHtml {
  let blocked = false;
  const onBlocked = (): void => {
    blocked = true;
  };

  // Feuilles de style : conservées (mise en page mobile de beaucoup de lettres), mais nettoyées à part.
  const styles: string[] = [];
  const withoutStyles = source.replace(/<style\b[^>]*>([\s\S]*?)(?:<\/style\s*>|$)/gi, (_all, css: string) => {
    const clean = cleanCss(css, opts, onBlocked);
    if (clean) styles.push(clean);
    return '';
  });

  const resolveImage = (src: string): string | undefined => {
    const url = src.trim();
    if (/^cid:/i.test(url)) {
      let id = url.slice(4);
      try {
        id = decodeURIComponent(id);
      } catch {
        // Identifiant non encodé.
      }
      return opts.resolveCid?.(id);
    }
    if (SAFE_DATA_IMAGE.test(url)) return url;
    if (REMOTE.test(url)) {
      if (opts.allowRemoteImages) return url.startsWith('//') ? `https:${url}` : url;
      onBlocked();
    }
    return undefined;
  };

  const clean = sanitizeHtml(withoutStyles, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: {
      '*': COMMON_ATTRS,
      a: ['href', 'name', 'target', 'rel'],
      img: ['src', 'alt', 'border', 'hspace', 'vspace', 'data-remote-blocked'],
      table: ['border', 'cellpadding', 'cellspacing', 'summary'],
      td: ['colspan', 'rowspan', 'nowrap', 'headers', 'scope'],
      th: ['colspan', 'rowspan', 'nowrap', 'headers', 'scope'],
      col: ['span'],
      colgroup: ['span'],
      font: ['color', 'face', 'size'],
      ol: ['start', 'type', 'reversed'],
      ul: ['type'],
      li: ['value'],
      br: ['clear'],
      hr: ['size', 'noshade', 'color'],
      time: ['datetime'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['http', 'https', 'data'] },
    allowedSchemesAppliedToAttributes: ['href', 'src'],
    allowProtocolRelative: true,
    // Le style est filtré par cleanCss ; parseStyleAttributes supprimerait les propriétés inconnues.
    parseStyleAttributes: false,
    nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'title', 'head', 'iframe', 'object', 'embed', 'template', 'svg', 'math'],
    // Un document complet a un <head> : son contenu est jeté, mais pas le <body>.
    transformTags: {
      '*': (tagName, attribs) => {
        const out: Record<string, string> = { ...attribs };
        if (out.style !== undefined) {
          const css = cleanCss(out.style, opts, onBlocked);
          if (css) out.style = css;
          else delete out.style;
        }
        // Image de fond à l'ancienne (<td background="…">) : seulement signalée, jamais conservée.
        if (out.background !== undefined) {
          if (!opts.allowRemoteImages && REMOTE.test(out.background.trim())) onBlocked();
          else if (opts.allowRemoteImages && REMOTE.test(out.background.trim())) {
            const url = out.background.trim().replace(/["\r\n\s()]/g, encodeURIComponent);
            out.style = `${out.style ? `${out.style};` : ''}background-image:url("${url}")`;
          }
          delete out.background;
        }
        if (tagName === 'a') {
          if (out.href !== undefined) {
            out.target = '_blank';
            out.rel = 'noopener noreferrer';
          } else {
            delete out.target;
          }
        }
        if (tagName === 'img') {
          const src = out.src === undefined ? undefined : resolveImage(out.src);
          if (src) out.src = src;
          else {
            if (out.src !== undefined && REMOTE.test(out.src.trim())) out['data-remote-blocked'] = '1';
            delete out.src;
          }
          if (out.srcset !== undefined && !opts.allowRemoteImages && out.src === undefined) onBlocked();
          delete out.srcset;
        }
        return { tagName, attribs: out };
      },
    },
  });

  const css = styles.length ? `<style>${styles.join('\n').replace(/</g, '')}</style>` : '';
  return { html: css + clean, blockedRemoteImages: blocked };
}
