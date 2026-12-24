import { colorVar } from '../lib/color';
import { frenchSpaces } from '../lib/format';
import type { SentencePart } from '../lib/rule-sentence';

/** Phrase d'une règle : les valeurs choisies ressortent, le libellé garde sa couleur. */
export function Sentence({ parts }: { parts: SentencePart[] }) {
  return (
    <>
      {parts.map((p, i) =>
        p.color ? (
          <span key={i} className="chip" style={colorVar(p.color)}>
            {p.text}
          </span>
        ) : p.strong ? (
          <strong key={i}>{frenchSpaces(p.text)}</strong>
        ) : (
          <span key={i}>{frenchSpaces(p.text)}</span>
        ),
      )}
    </>
  );
}
