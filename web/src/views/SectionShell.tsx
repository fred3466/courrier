/** Cadre commun des rubriques de réglages : titre, retour, action, pied de page facultatif. */
import type { ReactNode } from 'react';
import { IconButton } from '../components/ui';
import { useNav } from '../state/context';

export function SectionShell(props: { title: string; children: ReactNode; action?: ReactNode; footer?: ReactNode; onBack?: () => void }) {
  const nav = useNav();
  return (
    <section className="view settings" aria-label={props.title}>
      <header className="topbar">
        <IconButton icon="back" label="Retour" onClick={props.onBack ?? (() => nav.back())} />
        <div className="topbar-title">
          <h1>{props.title}</h1>
        </div>
        {props.action}
      </header>
      <div className="scroll settings-scroll">{props.children}</div>
      {props.footer ? <footer className="form-foot">{props.footer}</footer> : null}
    </section>
  );
}
