/** Liens d'une conversation vers les objets d'autres logiciels : consulter, ajouter, détacher. */
import { useState } from 'react';
import type { ConversationDetail } from '@courrier/shared';
import { useClient, useStore } from '../state/context';
import { Icon } from './Icon';
import { IconButton, Sheet } from './ui';

export function LinksSheet({ conversation, onClose }: { conversation: ConversationDetail; onClose: () => void }) {
  const client = useClient();
  const store = useStore();
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);

  const add = async () => {
    let parsed: URL;
    try {
      parsed = new URL(url.trim());
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error();
    } catch {
      store.toast('Collez une adresse complète, commençant par https://.', 'error');
      return;
    }
    setBusy(true);
    const externalId = parsed.pathname.split('/').filter(Boolean).pop() ?? parsed.hostname;
    const link = await store.run(() => client.addLink(conversation.id, { app: parsed.hostname, kind: 'lien', externalId, title: title.trim() || undefined, url: parsed.href }), 'Lien ajouté');
    setBusy(false);
    if (!link) return;
    setUrl('');
    setTitle('');
  };

  return (
    <Sheet title="Liens vers d'autres logiciels" onClose={onClose}>
      {conversation.links.length > 0 ? (
        <ul>
          {conversation.links.map((link) => (
            <li key={link.id} className="line">
              <Icon name="link" size={18} />
              <span className="line-text">
                {link.url && /^https?:/i.test(link.url) ? (
                  <a href={link.url} target="_blank" rel="noopener noreferrer">
                    {link.title ?? link.externalId}
                  </a>
                ) : (
                  <strong>{link.title ?? link.externalId}</strong>
                )}
                <small>
                  {link.app}, {link.kind} {link.externalId}
                </small>
              </span>
              <IconButton icon="close" label={`Détacher ${link.title ?? link.externalId}`} onClick={() => void store.attempt(() => client.removeLink(conversation.id, link.id), 'Lien détaché')} />
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <label className="input-row">
          <span>Adresse à rattacher</span>
          <input type="url" inputMode="url" value={url} placeholder="https://projets.exemple.fr/p/42" onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label className="input-row">
          <span>Titre (facultatif)</span>
          <input type="text" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <button type="submit" className="btn" disabled={busy || !url.trim()}>
          Ajouter le lien
        </button>
      </form>
    </Sheet>
  );
}
