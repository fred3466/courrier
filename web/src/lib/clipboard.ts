/** Copie un texte ; repli sur la sélection quand l'API moderne est refusée (page en http ou en cadre). */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    // Dans la feuille ouverte : hors d'elle, la sélection serait perdue.
    (document.querySelector('.sheet') ?? document.body).appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}
