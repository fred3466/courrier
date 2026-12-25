/**
 * Écriture d'un message : compte d'envoi, destinataires en pastilles avec suggestions,
 * Cc/Cci repliés, citation, pièces jointes, enregistrement automatique, envoi.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Account, Address, AttachmentMeta, DraftInput, Id, ReplyMode } from '@courrier/shared';
import { errorMessage } from '../api/errors';
import { Icon } from '../components/Icon';
import { splitQuote } from '../components/MessageBody';
import { ErrorState, IconButton, MenuItem, Sheet, Spinner } from '../components/ui';
import { colorVar } from '../lib/color';
import { displayName, formatSize, formatTime, parseAddress } from '../lib/format';
import { useApp, useClient, useNav, useStore } from '../state/context';

const TITLES: Record<ReplyMode, string> = {
  new: 'Nouveau message',
  reply: 'Réponse',
  replyAll: 'Réponse à tous',
  forward: 'Transfert',
};

interface Fields {
  accountId: Id;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  body: string;
  quote: string;
  replyMode: ReplyMode;
  relatedMessageId?: Id;
}

function toInput(f: Fields, includeQuote: boolean): DraftInput {
  const bodyText = includeQuote && f.quote ? `${f.body.trimEnd()}\n\n${f.quote}` : f.body;
  return {
    accountId: f.accountId,
    to: f.to,
    cc: f.cc,
    bcc: f.bcc,
    subject: f.subject,
    bodyText,
    replyMode: f.replyMode,
    relatedMessageId: f.relatedMessageId,
  };
}

export function ComposeView(props: { draftId?: Id; mode?: ReplyMode; relatedMessageId?: Id }) {
  const client = useClient();
  const store = useStore();
  const nav = useNav();
  const accounts = useApp((s) => s.accounts);

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fields, setFields] = useState<Fields | null>(null);
  const [attachments, setAttachments] = useState<AttachmentMeta[]>([]);
  const [showCc, setShowCc] = useState(false);
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [keepQuote, setKeepQuote] = useState(true);
  const [save, setSave] = useState<{ state: 'clean' | 'dirty' | 'saving' | 'saved' | 'error'; at?: number; error?: string }>({ state: 'clean' });
  const [sending, setSending] = useState(false);
  const [picker, setPicker] = useState(false);
  const [uploading, setUploading] = useState(0);

  const draftId = useRef<Id | null>(props.draftId ?? null);
  const latest = useRef<{ fields: Fields | null; keepQuote: boolean }>({ fields: null, keepQuote: true });
  latest.current = { fields, keepQuote };
  const dirty = useRef(false);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closed = useRef(false);
  const busy = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  // Chargement : brouillon existant, ou préparation d'une réponse / d'un transfert.
  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    const load = async () => {
      if (props.draftId) {
        const draft = await client.getDraft(props.draftId);
        if (cancelled) return;
        const { main, quote } = splitQuote(draft.bodyText);
        setFields({ ...draft, body: quote ? main : draft.bodyText, quote, replyMode: draft.replyMode ?? 'new' });
        setAttachments(draft.attachments);
        setShowCc(draft.cc.length > 0 || draft.bcc.length > 0);
        if (draft.status === 'error') setSave({ state: 'error', error: draft.error ?? "L'envoi a échoué." });
      } else {
        const prepared = await client.prepareDraft(props.mode ?? 'new', props.relatedMessageId);
        if (cancelled) return;
        const { main, quote } = splitQuote(prepared.bodyText);
        setFields({ ...prepared, body: quote ? main : prepared.bodyText, quote, replyMode: prepared.replyMode ?? props.mode ?? 'new' });
        setShowCc(prepared.cc.length > 0);
      }
      setStatus('ready');
    };
    load().catch((error: unknown) => {
      if (cancelled) return;
      setLoadError(errorMessage(error));
      setStatus('error');
    });
    return () => {
      cancelled = true;
    };
  }, [client, props.draftId, props.mode, props.relatedMessageId]);

  /** Enregistre l'état courant ; les enregistrements se suivent, jamais en parallèle. */
  const flush = useCallback((): Promise<void> => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    const run = chain.current.catch(() => {}).then(async () => {
      const current = latest.current.fields;
      if (!current || !dirty.current) return;
      dirty.current = false;
      setSave({ state: 'saving' });
      try {
        const input = toInput(current, latest.current.keepQuote);
        const saved = draftId.current ? await client.updateDraft(draftId.current, input) : await client.createDraft(input);
        draftId.current = saved.id;
        if (!closed.current) setSave(dirty.current ? { state: 'dirty' } : { state: 'saved', at: Date.now() });
      } catch (error) {
        dirty.current = true;
        if (!closed.current) setSave({ state: 'error', error: errorMessage(error) });
        throw error;
      }
    });
    chain.current = run;
    return run.catch(() => {});
  }, [client]);

  const touch = useCallback(() => {
    dirty.current = true;
    setSave((s) => (s.state === 'saving' ? s : { state: 'dirty' }));
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 1200);
  }, [flush]);

  const change = useCallback(
    (patch: Partial<Fields>) => {
      setFields((f) => (f ? { ...f, ...patch } : f));
      touch();
    },
    [touch],
  );

  // En quittant l'écran, ce qui reste à enregistrer part quand même.
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      if (dirty.current) void flush();
    };
  }, [flush]);

  // Session expirée puis rétablie : le texte est resté à l'écran, on l'enregistre dès la reconnexion.
  const locked = useApp((s) => s.locked);
  useEffect(() => {
    if (!locked && dirty.current) void flush();
  }, [locked, flush]);

  // Hauteur du texte ajustée au contenu.
  const body = fields?.body ?? '';
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight, 160)}px`;
  }, [body, status]);

  const account = useMemo(() => accounts.find((a) => a.id === fields?.accountId), [accounts, fields?.accountId]);

  if (status === 'loading') {
    return (
      <section className="view compose">
        <header className="topbar">
          <IconButton icon="close" label="Fermer" onClick={() => nav.back()} />
        </header>
        <Spinner label="Préparation du message…" />
      </section>
    );
  }
  if (status === 'error' || !fields) {
    return (
      <section className="view compose">
        <header className="topbar">
          <IconButton icon="close" label="Fermer" onClick={() => nav.back()} />
        </header>
        <ErrorState message={loadError ?? 'Brouillon introuvable.'} />
      </section>
    );
  }

  const switchAccount = (next: Account) => {
    // La signature suit le compte d'envoi.
    let nextBody = fields.body;
    const oldSig = account?.signature ? `-- \n${account.signature}` : null;
    const newSig = next.signature ? `-- \n${next.signature}` : '';
    if (oldSig && nextBody.includes(oldSig)) nextBody = nextBody.replace(oldSig, newSig);
    else if (!oldSig && newSig && !nextBody.includes(newSig)) nextBody = `${nextBody.trimEnd()}\n\n${newSig}`;
    change({ accountId: next.id, body: nextBody });
    setPicker(false);
  };

  const close = async () => {
    if (dirty.current) {
      await flush();
      if (draftId.current) store.toast('Brouillon enregistré', 'info');
    }
    nav.back();
  };

  const discard = async () => {
    const hasContent = draftId.current !== null || dirty.current;
    if (hasContent) {
      const ok = await store.confirm({ title: 'Supprimer ce brouillon ?', message: 'Le texte écrit sera perdu.', confirmLabel: 'Supprimer', danger: true });
      if (!ok) return;
    }
    if (timer.current !== null) clearTimeout(timer.current);
    dirty.current = false;
    await chain.current.catch(() => {});
    if (draftId.current) await store.attempt(() => client.deleteDraft(draftId.current ?? ''));
    nav.back();
  };

  const send = async () => {
    // `sending` n'est à jour qu'au rendu suivant : un double appui passerait entre les deux.
    if (busy.current) return;
    busy.current = true;
    try {
      await sendNow();
    } finally {
      busy.current = false;
    }
  };

  const sendNow = async () => {
    if (uploading > 0) {
      store.toast('Une pièce jointe est encore en cours d’ajout.', 'error');
      return;
    }
    if (fields.to.length + fields.cc.length + fields.bcc.length === 0) {
      store.toast('Ajoutez au moins un destinataire.', 'error');
      return;
    }
    if (!fields.subject.trim()) {
      const ok = await store.confirm({ title: 'Envoyer sans objet ?', confirmLabel: 'Envoyer quand même' });
      if (!ok) return;
    }
    setSending(true);
    dirty.current = true;
    await flush();
    const id = draftId.current;
    if (!id || dirty.current) {
      setSending(false);
      store.toast("Le brouillon n'a pas pu être enregistré : envoi annulé.", 'error');
      return;
    }
    const ok = await store.attempt(() => client.sendDraft(id));
    if (!ok) {
      setSending(false);
      return;
    }
    // Des adresses refusées par le serveur : le brouillon est resté, adressé à elles seules.
    const left = (await client.listDrafts().catch(() => [])).find((d) => d.id === id && d.status === 'error');
    if (left) store.toast(left.error ?? 'Certains destinataires ont été refusés : voir « Brouillons ».', 'error');
    else store.toast('Message envoyé', 'success');
    nav.back();
  };

  const addFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const list = [...files];
    setUploading((n) => n + list.length);
    dirty.current = true;
    await flush();
    const id = draftId.current;
    for (const file of list) {
      if (id) {
        const meta = await store.run(() => client.uploadDraftAttachment(id, file, file.name));
        if (meta) setAttachments((a) => [...a, meta]);
      }
      setUploading((n) => n - 1);
    }
    if (fileInput.current) fileInput.current.value = '';
  };

  const removeAttachment = (attachment: AttachmentMeta) => {
    const id = draftId.current;
    if (!id) return;
    // Retirée de l'écran seulement si elle l'est du message : sinon elle partirait sans qu'on le voie.
    void store.attempt(() => client.removeDraftAttachment(id, attachment.id)).then((ok) => {
      if (ok) setAttachments((a) => a.filter((x) => x.id !== attachment.id));
    });
  };

  const saveText =
    save.state === 'saving'
      ? 'Enregistrement…'
      : save.state === 'saved' && save.at
        ? `Enregistré à ${formatTime(save.at)}`
        : save.state === 'dirty'
          ? 'Non enregistré'
          : '';

  return (
    <section className="view compose" aria-label={TITLES[fields.replyMode]}>
      <header className="topbar">
        <IconButton icon="close" label="Fermer et garder le brouillon" onClick={() => void close()} />
        <div className="topbar-title">
          <h1>{TITLES[fields.replyMode]}</h1>
          {saveText ? <p>{saveText}</p> : null}
        </div>
        <IconButton icon="attach" label="Joindre un fichier" onClick={() => fileInput.current?.click()} />
        <IconButton icon="trash" label="Supprimer le brouillon" onClick={() => void discard()} />
        <button type="button" className="btn is-primary send-btn" disabled={sending || uploading > 0} onClick={() => void send()}>
          <Icon name="send" size={17} />
          {sending ? 'Envoi…' : 'Envoyer'}
        </button>
      </header>

      <div className="scroll compose-scroll">
        {save.state === 'error' ? (
          <p className="compose-error" role="alert">
            <Icon name="alert" size={16} />
            {save.error ?? 'Enregistrement impossible'}
          </p>
        ) : null}
        <div className="compose-fields">
          <div className="compose-line">
            <span className="compose-label">De</span>
            <button type="button" className="account-pick" style={colorVar(account?.color ?? '#64748b')} onClick={() => setPicker(true)} aria-label="Changer de compte d'envoi">
              <span className="account-dot" aria-hidden="true" />
              <strong>{account?.label ?? 'Compte'}</strong>
              <span className="account-pick-email">{account?.email}</span>
              <Icon name="chevronDown" size={16} />
            </button>
          </div>
          <AddressField
            label="À"
            value={fields.to}
            onChange={(to) => change({ to })}
            autoFocus={fields.to.length === 0}
            trailing={
              showCc ? null : (
                <button type="button" className="link-btn" onClick={() => setShowCc(true)}>
                  Cc, Cci
                </button>
              )
            }
          />
          {showCc ? (
            <>
              <AddressField label="Cc" value={fields.cc} onChange={(cc) => change({ cc })} />
              <AddressField label="Cci" value={fields.bcc} onChange={(bcc) => change({ bcc })} />
            </>
          ) : null}
          <label className="compose-line">
            <span className="compose-label">Objet</span>
            <input type="text" className="compose-subject" value={fields.subject} onChange={(e) => change({ subject: e.target.value })} />
          </label>
        </div>

        <textarea
          ref={bodyRef}
          className="compose-body"
          aria-label="Message"
          placeholder="Écrivez votre message"
          value={fields.body}
          autoFocus={fields.to.length > 0}
          onChange={(e) => change({ body: e.target.value })}
        />

        {fields.quote ? (
          <div className={`compose-quote${keepQuote ? '' : ' is-off'}`}>
            <div className="compose-quote-bar">
              <Icon name={fields.replyMode === 'forward' ? 'forward' : 'reply'} size={15} />
              <span>{keepQuote ? (fields.replyMode === 'forward' ? 'Message transféré inclus' : 'Citation incluse') : 'Citation retirée'}</span>
              <span className="spacer" />
              {keepQuote ? (
                <button type="button" className="link-btn" onClick={() => setQuoteOpen((o) => !o)} aria-expanded={quoteOpen}>
                  {quoteOpen ? 'Masquer' : 'Afficher'}
                </button>
              ) : null}
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setKeepQuote((k) => !k);
                  touch();
                }}
              >
                {keepQuote ? 'Retirer' : 'Remettre'}
              </button>
            </div>
            {keepQuote && quoteOpen ? <pre>{fields.quote}</pre> : null}
          </div>
        ) : null}

        {attachments.length > 0 || uploading > 0 ? (
          <ul className="attachments compose-attachments" aria-label="Pièces jointes">
            {attachments.map((a) => (
              <li key={a.id}>
                <span className="attachment">
                  <Icon name={a.contentType.startsWith('image/') ? 'image' : 'attach'} size={16} />
                  <span className="attachment-name">{a.filename}</span>
                  <small>{formatSize(a.size)}</small>
                  <button type="button" className="attachment-remove" aria-label={`Retirer ${a.filename}`} onClick={() => removeAttachment(a)}>
                    <Icon name="close" size={14} />
                  </button>
                </span>
              </li>
            ))}
            {uploading > 0 ? (
              <li>
                <span className="attachment is-busy">Ajout en cours…</span>
              </li>
            ) : null}
          </ul>
        ) : null}
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => void addFiles(e.target.files)} />
      </div>

      {picker ? (
        <Sheet title="Envoyer depuis" onClose={() => setPicker(false)}>
          <div className="menu">
            {accounts
              .filter((a) => a.enabled)
              .map((a) => (
                <MenuItem key={a.id} swatch={a.color} label={a.label} hint={a.email} checked={a.id === fields.accountId} onClick={() => switchAccount(a)} />
              ))}
          </div>
        </Sheet>
      ) : null}
    </section>
  );
}

/** Champ de destinataires : pastilles, saisie libre et suggestions de contacts. */
function AddressField(props: { label: string; value: Address[]; onChange: (value: Address[]) => void; autoFocus?: boolean; trailing?: ReactNode }) {
  const client = useClient();
  const [text, setText] = useState('');
  const [suggestions, setSuggestions] = useState<Address[]>([]);
  const [focused, setFocused] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const q = text.trim();
    if (q.length < 1) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      client
        .searchContacts(q)
        .then((list) => {
          if (cancelled) return;
          const taken = new Set(props.value.map((a) => a.address.toLowerCase()));
          setSuggestions(list.filter((a) => !taken.has(a.address.toLowerCase())).slice(0, 5));
        })
        .catch(() => {});
    }, 140);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [client, text, props.value]);

  const add = (address: Address) => {
    if (!props.value.some((a) => a.address.toLowerCase() === address.address.toLowerCase())) props.onChange([...props.value, address]);
    setText('');
    setSuggestions([]);
    setInvalid(false);
  };

  const commit = (): boolean => {
    if (!text.trim()) return true;
    const parsed = parseAddress(text);
    if (!parsed) {
      setInvalid(true);
      return false;
    }
    add(parsed);
    return true;
  };

  return (
    <div className={`compose-line is-addresses${invalid ? ' is-invalid' : ''}`}>
      <span className="compose-label" onClick={() => inputRef.current?.focus()}>
        {props.label}
      </span>
      <div className="address-field" onClick={() => inputRef.current?.focus()}>
        {props.value.map((a) => (
          <span key={a.address} className="address-chip" title={a.address}>
            {displayName(a)}
            <button
              type="button"
              aria-label={`Retirer ${displayName(a)}`}
              onClick={(e) => {
                e.stopPropagation();
                props.onChange(props.value.filter((x) => x.address !== a.address));
              }}
            >
              <Icon name="close" size={13} />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          type="email"
          inputMode="email"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label={`Destinataires : ${props.label}`}
          aria-invalid={invalid}
          autoFocus={props.autoFocus}
          value={text}
          onChange={(e) => {
            const next = e.target.value;
            setInvalid(false);
            // Une virgule ou un point-virgule valide l'adresse en cours.
            if (/[,;]$/.test(next)) {
              const parsed = parseAddress(next);
              if (parsed) {
                add(parsed);
                return;
              }
            }
            setText(next);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === 'Tab') {
              if (text.trim()) {
                const first = suggestions[0];
                if (e.key === 'Enter' && first && !parseAddress(text)) {
                  e.preventDefault();
                  add(first);
                } else if (!commit() || e.key === 'Enter') e.preventDefault();
              }
            } else if (e.key === 'Backspace' && text === '' && props.value.length > 0) {
              props.onChange(props.value.slice(0, -1));
            }
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            // Laisse le temps d'un appui sur une suggestion.
            setTimeout(() => {
              setFocused(false);
              commit();
            }, 150);
          }}
        />
        {focused && suggestions.length > 0 ? (
          <ul className="suggestions" role="listbox" aria-label="Contacts suggérés">
            {suggestions.map((s) => (
              <li key={s.address}>
                <button
                  type="button"
                  role="option"
                  aria-selected="false"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    add(s);
                    inputRef.current?.focus();
                  }}
                >
                  <strong>{displayName(s)}</strong>
                  <small>{s.address}</small>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {props.trailing}
      {invalid ? (
        <small className="compose-invalid" role="alert">
          Adresse incomplète
        </small>
      ) : null}
    </div>
  );
}
