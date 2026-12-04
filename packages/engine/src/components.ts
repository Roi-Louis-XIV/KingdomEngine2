/**
 * Rendu neutre, calqué sur les Components V2 de Discord.
 * Le bot Discord et l'émulateur du Studio affichent exactement cet arbre.
 */
import type { ButtonStyle } from './model.ts';

export interface RButton {
  type: 'button';
  label: string;
  emoji?: string;
  style: ButtonStyle;
  customId: string;
  disabled?: boolean;
}
export interface RSelectOption {
  label: string;
  value: string;
  description?: string;
  emoji?: string;
  default?: boolean;
}
export interface RSelect {
  type: 'select';
  customId: string;
  placeholder: string;
  options: RSelectOption[];
}
export interface RText {
  type: 'text';
  content: string;
}
export interface RSeparator {
  type: 'separator';
  large?: boolean;
}
export interface RSection {
  type: 'section';
  texts: RText[];
  accessory: RButton;
}
export interface RActionRow {
  type: 'row';
  items: RButton[] | [RSelect];
}
export interface RContainer {
  type: 'container';
  accent?: number;
  children: (RText | RSeparator | RSection | RActionRow)[];
}

export type RTopLevel = RContainer | RText | RSeparator | RSection | RActionRow;

export interface RenderedMessage {
  components: RTopLevel[];
}

// Limites Discord (Components V2) — vérifiées dans validateRendered().
export const DISCORD_LIMITS = {
  totalComponents: 40,
  totalTextLength: 4000,
  customIdLength: 100,
  buttonLabel: 80,
  buttonsPerRow: 5,
  selectOptions: 25,
  optionLabel: 100,
  optionDescription: 100,
  placeholder: 150,
  sectionTexts: 3,
} as const;

export function countComponents(msg: RenderedMessage): number {
  let n = 0;
  const visit = (c: RTopLevel | RText | RButton | RSelect): void => {
    n += 1;
    if (c.type === 'container') c.children.forEach(visit);
    else if (c.type === 'section') {
      c.texts.forEach(visit);
      visit(c.accessory);
    } else if (c.type === 'row') (c.items as (RButton | RSelect)[]).forEach(visit);
  };
  msg.components.forEach(visit);
  return n;
}

/** Retourne la liste des violations des limites Discord (vide = valide). */
export function validateRendered(msg: RenderedMessage): string[] {
  const L = DISCORD_LIMITS;
  const issues: string[] = [];
  const total = countComponents(msg);
  if (total > L.totalComponents) issues.push(`${total} composants (max ${L.totalComponents})`);
  let textLength = 0;
  const checkButton = (b: RButton) => {
    if (b.customId.length > L.customIdLength) issues.push(`customId trop long : ${b.customId}`);
    if (b.label.length > L.buttonLabel) issues.push(`libellé de bouton trop long : ${b.label}`);
    if (!b.label && !b.emoji) issues.push('bouton sans libellé ni emoji');
  };
  const visit = (c: RTopLevel | RText): void => {
    switch (c.type) {
      case 'text':
        textLength += c.content.length;
        if (!c.content.trim()) issues.push('texte vide');
        break;
      case 'container':
        if (c.children.length === 0) issues.push('encadré vide');
        c.children.forEach(visit);
        break;
      case 'section':
        if (c.texts.length < 1 || c.texts.length > L.sectionTexts) issues.push('section : 1 à 3 textes');
        c.texts.forEach(visit);
        checkButton(c.accessory);
        break;
      case 'row': {
        const items = c.items as (RButton | RSelect)[];
        if (items.length === 0) issues.push('rangée vide');
        if (items.some((i) => i.type === 'select') && items.length !== 1)
          issues.push('un menu déroulant doit être seul dans sa rangée');
        if (items.length > L.buttonsPerRow) issues.push(`${items.length} boutons dans une rangée (max 5)`);
        for (const i of items) {
          if (i.type === 'button') checkButton(i);
          else {
            if (i.customId.length > L.customIdLength) issues.push(`customId trop long : ${i.customId}`);
            if (i.placeholder.length > L.placeholder) issues.push(`texte du menu trop long : ${i.placeholder}`);
            if (i.options.length < 1 || i.options.length > L.selectOptions)
              issues.push(`menu « ${i.placeholder} » : ${i.options.length} options (1 à 25)`);
            const values = i.options.map((o) => o.value);
            if (new Set(values).size !== values.length) issues.push(`menu « ${i.placeholder} » : deux options ont la même valeur`);
            if (i.options.filter((o) => o.default).length > 1) issues.push(`menu « ${i.placeholder} » : plusieurs options par défaut`);
            for (const o of i.options) if (!o.label.trim() || !o.value || o.value.length > 100) issues.push(`option invalide : « ${o.label} » / ${o.value}`);
            for (const o of i.options) {
              if (o.label.length > L.optionLabel) issues.push(`option trop longue : ${o.label}`);
              if ((o.description?.length ?? 0) > L.optionDescription) issues.push(`description trop longue : ${o.label}`);
            }
          }
        }
        break;
      }
      case 'separator':
        break;
    }
  };
  msg.components.forEach(visit);
  if (textLength > L.totalTextLength) issues.push(`${textLength} caractères de texte (max ${L.totalTextLength})`);
  const ids = new Set<string>();
  const collect = (c: RTopLevel | RText): void => {
    if (c.type === 'container') c.children.forEach(collect);
    if (c.type === 'section') {
      if (ids.has(c.accessory.customId)) issues.push(`customId en double : ${c.accessory.customId}`);
      ids.add(c.accessory.customId);
    }
    if (c.type === 'row')
      for (const i of c.items as (RButton | RSelect)[]) {
        if (ids.has(i.customId)) issues.push(`customId en double : ${i.customId}`);
        ids.add(i.customId);
      }
  };
  msg.components.forEach(collect);
  return issues;
}

/**
 * Filet de sécurité avant l'envoi à Discord : ce qui dépasserait ses limites est raccourci plutôt que de faire
 * échouer tout le message (« Invalid Form Body »). Renvoie la liste des corrections (vide si tout allait bien).
 */
export function sanitizeRendered(msg: RenderedMessage): string[] {
  const L = DISCORD_LIMITS;
  const fixes: string[] = [];
  const clip = (s: string, n: number, what: string) => {
    if (s.length <= n) return s;
    fixes.push(`${what} raccourci`);
    return s.slice(0, n - 1) + '…';
  };
  const fixButton = (b: RButton) => {
    b.label = clip(b.label, L.buttonLabel, 'libellé de bouton');
    if (!b.label.trim() && !b.emoji) {
      b.label = '…';
      fixes.push('bouton sans libellé');
    }
  };
  const fixSelect = (sel: RSelect) => {
    sel.placeholder = clip(sel.placeholder, L.placeholder, 'texte de menu');
    const seen = new Set<string>();
    let defaults = 0;
    sel.options = sel.options.filter((o) => {
      if (!o.value || seen.has(o.value)) {
        fixes.push('option vide ou en double retirée');
        return false;
      }
      seen.add(o.value);
      return true;
    });
    if (sel.options.length > L.selectOptions) {
      fixes.push('menu limité à 25 options');
      sel.options = sel.options.slice(0, L.selectOptions);
    }
    for (const o of sel.options) {
      o.label = clip(o.label.trim() || o.value, L.optionLabel, 'option');
      if (o.description !== undefined) o.description = clip(o.description, L.optionDescription, 'description d’option');
      if (o.default && ++defaults > 1) {
        o.default = false;
        fixes.push('une seule option par défaut');
      }
    }
  };
  const fixRow = (r: RTopLevel & { type: 'row' }): RTopLevel[] => {
    const items = r.items as (RButton | RSelect)[];
    items.forEach((i) => (i.type === 'button' ? fixButton(i) : fixSelect(i)));
    const selects = items.filter((i) => i.type === 'select' && i.options.length) as RSelect[];
    const buttons = items.filter((i) => i.type === 'button') as RButton[];
    if (selects.length === items.length && selects.length === 1) return [r];
    if (selects.length + buttons.length !== items.length || selects.length > 1 || buttons.length > L.buttonsPerRow || (selects.length && buttons.length)) fixes.push('rangée réorganisée');
    const rows: RTopLevel[] = selects.map((x) => ({ type: 'row', items: [x] }) as RTopLevel);
    for (let i = 0; i < buttons.length; i += L.buttonsPerRow) rows.push({ type: 'row', items: buttons.slice(i, i + L.buttonsPerRow) } as RTopLevel);
    return rows;
  };
  const fixChildren = (list: (RTopLevel | RText)[]): (RTopLevel | RText)[] =>
    list.flatMap((c): (RTopLevel | RText)[] => {
      switch (c.type) {
        case 'text':
          return c.content.trim() ? [c] : (fixes.push('texte vide retiré'), []);
        case 'section':
          fixButton(c.accessory);
          c.texts = c.texts.filter((t) => t.content.trim()).slice(0, L.sectionTexts);
          return c.texts.length ? [c] : [];
        case 'container':
          c.children = fixChildren(c.children) as typeof c.children;
          return c.children.length ? [c] : [];
        case 'row':
          return fixRow(c);
        default:
          return [c];
      }
    });
  msg.components = fixChildren(msg.components) as RTopLevel[];
  // Texte total : on raccourcit les plus longs textes jusqu'à passer sous la limite.
  const texts: RText[] = [];
  const collect = (c: RTopLevel | RText): void => {
    if (c.type === 'text') texts.push(c);
    else if (c.type === 'container') c.children.forEach(collect);
    else if (c.type === 'section') c.texts.forEach(collect);
  };
  msg.components.forEach(collect);
  let total = texts.reduce((n, t) => n + t.content.length, 0);
  while (total > L.totalTextLength) {
    const longest = texts.reduce((a, b) => (b.content.length > a.content.length ? b : a));
    const cut = Math.max(20, longest.content.length - (total - L.totalTextLength) - 40);
    total -= longest.content.length - cut - 2;
    longest.content = `${longest.content.slice(0, cut)}\n…`;
    fixes.push('texte raccourci (limite de 4 000 caractères)');
    if (cut === 20) break;
  }
  return fixes;
}
