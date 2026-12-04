/**
 * Petites annonces (module ads, widget ads.board).
 * - « Je cherche » : l'auteur met de côté l'argent (quantité × prix). Qui a l'objet le fournit et est payé
 *   tout de suite ; les objets attendent l'auteur dans « Mes annonces » (son sac peut être plein).
 * - « Je vends » : l'auteur met de côté les objets. Qui achète paie l'auteur tout de suite (même absent).
 * - Une annonce expire après `durationHours` : l'argent restant revient à l'auteur, les objets l'attendent.
 * - « Écrire à l'auteur » lui envoie un message privé (pour s'arranger, se donner rendez-vous pour un échange).
 */
import type { AdsModule, Id } from './model.ts';
import type { AdState } from './state.ts';
import type { RTopLevel } from './components.ts';
import { type Ctx, RuleError, applyAction, findItem, itemName } from './rules.ts';
import { questTag } from './quests.ts';
import { type KitEnv, box, button, ctxFor, currencyName, duration, itemOption, money, nameOf, nextId, numberModal, readNumber, select } from './kit.ts';
import type { ModalRequest } from './map.ts';

type View = 'board' | 'mine' | 'new';
const ui = (env: KitEnv) => env.local(() => ({ view: 'board' as View, kind: 'buy' as AdState['kind'], cat: '', item: '', pick: '', filter: '' }));

const keyOf = (ctx: Ctx, m: AdsModule) => `${ctx.building.id}/${m.id}`;
function adsOf(ctx: Ctx, m: AdsModule): AdState[] {
  return ((ctx.state.ads ??= {})[keyOf(ctx, m)] ??= []);
}
const live = (a: AdState, now: number) => !a.closed && a.expiresAt > now && a.filled < a.qty;
const left = (a: AdState) => a.qty - a.filled;

/** Objets qu'on peut annoncer : ni outils (usure personnelle), ni catégories exclues. */
function allowed(ctx: Ctx, m: AdsModule, item: Id): boolean {
  const d = findItem(ctx.world, item);
  return !!d && !d.tool && !m.excludeCategories?.includes(d.category ?? '');
}

/** Clôt une annonce : l'argent non dépensé revient à l'auteur, les invendus l'attendent. */
function close(ctx: Ctx, m: AdsModule, a: AdState) {
  if (a.closed) return;
  a.closed = true;
  const author = ctx.state.players[a.author];
  if (a.kind === 'buy' && author) author.stats[m.currency] = (author.stats[m.currency] ?? 0) + left(a) * a.unitPrice;
  if (a.kind === 'sell') a.collect = (a.collect ?? 0) + left(a);
}

/** Horloge : annonces échues ; annonces closes sans rien à récupérer effacées après un jour. */
export function tickAds(ctx: Ctx) {
  for (const b of ctx.world.buildings)
    for (const m of b.modules) {
      if (m.type !== 'ads') continue;
      const key = `${b.id}/${m.id}`;
      const list = ctx.state.ads?.[key];
      if (!list?.length) continue;
      for (const a of list)
        if (!a.closed && a.expiresAt <= ctx.now) {
          close(ctx, m, a);
          ctx.events.push({ type: 'player.dm', player: a.author, text: `📌 Ton annonce « ${a.kind === 'buy' ? 'Je cherche' : 'Je vends'} ${a.qty} × ${itemName(ctx.world, a.item)} » a expiré.${a.collect ? ` Tu as ${a.collect} × ${itemName(ctx.world, a.item)} à récupérer (${b.name} › annonces › Mes annonces).` : ''}${a.kind === 'buy' && left(a) ? ` ${money(ctx, m.currency, left(a) * a.unitPrice)} te sont rendus.` : ''}` });
        }
      const keep = list.filter((a) => !a.closed || (a.collect ?? 0) > 0 || a.expiresAt > ctx.now - 24 * 3_600_000);
      if (keep.length !== list.length) ctx.state.ads![key] = keep;
    }
}

const line = (ctx: Ctx, m: AdsModule, a: AdState) =>
  `${a.kind === 'buy' ? '🔎 **Cherche**' : '💰 **Vend**'} ${left(a)} × ${itemName(ctx.world, a.item)} — **${money(ctx, m.currency, a.unitPrice)}** pièce · ${a.authorName}${a.text ? `\n-# « ${a.text} »` : ''}`;

export function renderAds(env: KitEnv, m: AdsModule, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const st = ui(env);
  const all = ctx.state.ads?.[keyOf(ctx, m)] ?? [];
  const mineCount = all.filter((a) => a.author === ctx.playerId && (live(a, ctx.now) || (a.collect ?? 0) > 0)).length;
  const tabs: RTopLevel = {
    type: 'row',
    items: [
      button(env.id('view', 'board'), 'Les annonces', st.view === 'board' ? 'primary' : 'secondary', '📌'),
      button(env.id('view', 'mine'), `Mes annonces${mineCount ? ` (${mineCount})` : ''}`, st.view === 'mine' ? 'primary' : 'secondary', '🗂️'),
      button(env.id('view', 'new'), 'Publier une annonce', st.view === 'new' ? 'primary' : 'success', '✏️'),
    ],
  };
  if (st.view === 'mine') return [tabs, ...renderMine(env, m, accent)];
  if (st.view === 'new') return [tabs, ...renderNew(env, m, accent)];
  const open = all.filter((a) => live(a, ctx.now));
  const kinds = [...new Set(open.map((a) => a.item))];
  if (st.filter && !kinds.includes(st.filter)) st.filter = '';
  const shown = (st.filter ? open.filter((a) => a.item === st.filter) : open).sort((a, b) => b.createdAt - a.createdAt);
  const others = shown.filter((a) => a.author !== ctx.playerId);
  const lines = [`### ${m.emoji ?? '📌'} ${m.name}`, `-# ${open.length} annonce${open.length > 1 ? 's' : ''}. Réponds même si l’auteur est absent : l’argent et les objets étaient mis de côté.`, ''];
  if (!shown.length) lines.push('*Aucune annonce pour l’instant : publie la première !*');
  for (const a of shown.slice(0, 10)) lines.push(`${line(ctx, m, a)} · ⏳ ${duration(a.expiresAt - ctx.now)}`);
  if (shown.length > 10) lines.push(`-# … et ${shown.length - 10} autre(s) : filtre par objet.`);
  const out: RTopLevel[] = [tabs, box(lines.join('\n'), accent)];
  if (kinds.length > 1) out.push(select(env.id('filter'), '🔎 Voir un seul objet…', [{ label: 'Tous les objets', value: '*', default: !st.filter }, ...kinds.slice(0, 24).map((i) => ({ ...itemOption(ctx, i), default: st.filter === i }))]));
  if (others.length) {
    out.push(
      select(
        env.id('answer'),
        '🤝 Répondre à une annonce…',
        others.map((a) =>
          itemOption(ctx, a.item, a.kind === 'buy' ? `Fournir à ${a.authorName} · ${money(ctx, m.currency, a.unitPrice)} pièce · tu en as ${ctx.player.items[a.item] ?? 0}` : `Acheter à ${a.authorName} · ${money(ctx, m.currency, a.unitPrice)} pièce · ${left(a)} dispo`, a.id),
        ),
      ),
    );
    out.push(select(env.id('write'), '✉️ Écrire à l’auteur d’une annonce…', others.map((a) => ({ label: `${a.authorName} — ${a.kind === 'buy' ? 'cherche' : 'vend'} ${findItem(ctx.world, a.item)?.name ?? a.item}`, value: a.id, emoji: '✉️' }))));
  }
  return out;
}

function renderMine(env: KitEnv, m: AdsModule, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const mine = (ctx.state.ads?.[keyOf(ctx, m)] ?? []).filter((a) => a.author === ctx.playerId && (live(a, ctx.now) || (a.collect ?? 0) > 0));
  const lines = [`### 🗂️ Mes annonces`, `-# ${m.maxPerPlayer ?? 3} annonces en cours au plus · durée ${m.durationHours ?? 72} h.`, ''];
  if (!mine.length) lines.push('*Tu n’as aucune annonce en cours.*');
  for (const a of mine)
    lines.push(
      `${live(a, ctx.now) ? '' : '🔒 *close* · '}${a.kind === 'buy' ? '🔎 Je cherche' : '💰 Je vends'} ${a.qty} × ${itemName(ctx.world, a.item)} à ${money(ctx, m.currency, a.unitPrice)} — ${a.filled}/${a.qty} ${a.kind === 'buy' ? 'reçus' : 'vendus'}${live(a, ctx.now) ? ` · ⏳ ${duration(a.expiresAt - ctx.now)}` : ''}${a.collect ? ` · 📥 **${a.collect} à récupérer**` : ''}`,
    );
  const out: RTopLevel[] = [box(lines.join('\n'), accent)];
  const toCollect = mine.filter((a) => (a.collect ?? 0) > 0);
  if (toCollect.length) out.push(select(env.id('collect'), '📥 Récupérer dans mon sac…', toCollect.map((a) => itemOption(ctx, a.item, `${a.collect} à récupérer`, a.id))));
  const running = mine.filter((a) => live(a, ctx.now));
  if (running.length) out.push(select(env.id('withdraw'), '🗑️ Retirer une annonce…', running.map((a) => itemOption(ctx, a.item, `${a.kind === 'buy' ? 'Je cherche' : 'Je vends'} · ${a.filled}/${a.qty}`, a.id))));
  return out;
}

function renderNew(env: KitEnv, m: AdsModule, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const st = ui(env);
  const out: RTopLevel[] = [
    box(
      `### ✏️ Publier une annonce\n${st.kind === 'buy' ? '🔎 **Je cherche** : l’argent (quantité × prix) est mis de côté tout de suite ; qui te fournit est payé aussitôt, et les objets t’attendent ici.' : '💰 **Je vends** : les objets quittent ton sac et sont mis de côté ; qui les achète te paie aussitôt, même si tu es absent.'}\n-# Une annonce dure ${m.durationHours ?? 72} h ; à la fin, ce qui reste te revient.`,
      accent,
    ),
    { type: 'row', items: [button(env.id('kind', 'buy'), 'Je cherche', st.kind === 'buy' ? 'primary' : 'secondary', '🔎'), button(env.id('kind', 'sell'), 'Je vends', st.kind === 'sell' ? 'primary' : 'secondary', '💰')] },
  ];
  if (st.kind === 'sell') {
    const bag = Object.entries(ctx.player.items)
      .filter(([i, q]) => q > 0 && allowed(ctx, m, i))
      .sort((a, b) => b[1] - a[1]);
    out.push(bag.length ? select(env.id('item'), '💰 Quel objet de ton sac ?', bag.map(([i, q]) => itemOption(ctx, i, `${q} dans ton sac`))) : box('*Rien à vendre dans ton sac.*', accent));
    return out;
  }
  // « Je cherche » : tous les objets du monde, rangés par catégorie (25 au plus par menu).
  const items = ctx.world.items.filter((i) => allowed(ctx, m, i.id));
  const cats = [...new Set(items.map((i) => i.category ?? 'Divers'))].sort();
  if (cats.length > 1) out.push(select(env.id('cat'), '📂 Catégorie…', cats.map((c) => ({ label: c, value: c, default: st.cat === c }))));
  const list = cats.length > 1 ? items.filter((i) => (i.category ?? 'Divers') === st.cat) : items;
  if (list.length) out.push(select(env.id('item'), '🔎 Quel objet cherches-tu ?', list.map((i) => itemOption(ctx, i.id, `tu en as ${ctx.player.items[i.id] ?? 0}`))));
  return out;
}

export function handleAds(env: KitEnv, m: AdsModule, verb: string, arg: string, values: string[]): { notice?: string; modal?: ModalRequest } {
  const { ctx } = env;
  const st = ui(env);
  const p = ctx.player;
  const value = values[0] ?? '';
  const list = adsOf(ctx, m);
  const find = (id: Id) => {
    const a = list.find((x) => x.id === id);
    if (!a || !live(a, ctx.now)) throw new RuleError('Cette annonce n’est plus en cours.');
    return a;
  };
  switch (verb) {
    case 'view':
      st.view = arg === 'mine' ? 'mine' : arg === 'new' ? 'new' : 'board';
      return {};
    case 'kind':
      st.kind = arg === 'sell' ? 'sell' : 'buy';
      return {};
    case 'cat':
      st.cat = value;
      return {};
    case 'filter':
      st.filter = value === '*' ? '' : value;
      return {};
    case 'item': {
      if (!allowed(ctx, m, value)) throw new RuleError('Cet objet ne s’annonce pas.');
      const count = list.filter((a) => a.author === ctx.playerId && live(a, ctx.now)).length;
      if (count >= (m.maxPerPlayer ?? 3)) throw new RuleError(`Tu as déjà ${count} annonces en cours : retires-en une d’abord.`);
      st.item = value;
      const have = p.items[value] ?? 0;
      if (st.kind === 'sell' && !have) throw new RuleError('⚠️ Objet absent de ton sac.');
      const base = findItem(ctx.world, value)?.baseValue;
      return {
        modal: {
          verb: 'publish',
          title: `${st.kind === 'buy' ? 'Je cherche' : 'Je vends'} : ${findItem(ctx.world, value)?.name ?? value}`.slice(0, 45),
          fields: [
            { id: 'quantite', label: (st.kind === 'sell' ? `Combien ? (de 1 à ${have})` : 'Combien ?').slice(0, 45), style: 'short', min: 1, max: 4, required: true, value: String(st.kind === 'sell' ? have : 1) },
            { id: 'prix', label: `Prix à l’unité, en ${currencyName(ctx, m.currency)}${base ? ` (valeur ≈ ${base})` : ''}`.slice(0, 45), style: 'short', min: 1, max: 5, required: true, value: String(base ?? 5) },
            { id: 'mot', label: 'Un mot (facultatif)', style: 'short', min: 0, max: 80, required: false },
          ],
        },
      };
    }
    case 'publish': {
      const item = st.item;
      if (!allowed(ctx, m, item)) throw new RuleError('Choisis d’abord un objet.');
      if (list.filter((a) => a.author === ctx.playerId && live(a, ctx.now)).length >= (m.maxPerPlayer ?? 3)) throw new RuleError('Trop d’annonces en cours.');
      const qty = readNumber(values[0], st.kind === 'sell' ? (p.items[item] ?? 0) : 9999);
      const unitPrice = readNumber(values[1], 99999);
      const text = (values[2] ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
      if (st.kind === 'buy') {
        const total = qty * unitPrice;
        if ((p.stats[m.currency] ?? 0) < total) throw new RuleError(`Il te faut ${money(ctx, m.currency, total)} à mettre de côté (tu as ${money(ctx, m.currency, p.stats[m.currency] ?? 0)}).`);
        applyAction(ctx, { type: 'stat.add', stat: m.currency, amount: -total });
      } else applyAction(ctx, { type: 'item.take', item, qty });
      const a: AdState = { id: nextId(ctx, 'a'), kind: st.kind, author: ctx.playerId, authorName: nameOf(ctx), item, qty, filled: 0, unitPrice, createdAt: ctx.now, expiresAt: ctx.now + (m.durationHours ?? 72) * 3_600_000, ...(text ? { text } : {}) };
      list.push(a);
      st.view = 'board';
      questTag(ctx, 'ad:post');
      ctx.events.push({ type: 'announce', text: `📌 ${a.authorName} ${a.kind === 'buy' ? 'cherche' : 'vend'} ${qty} × ${itemName(ctx.world, item)} à ${money(ctx, m.currency, unitPrice)} pièce (${ctx.building.name}).`, source: m.name });
      return { notice: `📌 Annonce publiée pour ${m.durationHours ?? 72} h.${a.kind === 'buy' ? ` ${money(ctx, m.currency, qty * unitPrice)} mis de côté.` : ` ${qty} × ${itemName(ctx.world, item)} mis de côté.`}` };
    }
    case 'answer': {
      const a = find(value);
      if (a.author === ctx.playerId) throw new RuleError('C’est ta propre annonce.');
      st.pick = a.id;
      if (a.kind === 'buy') {
        const max = Math.min(left(a), p.items[a.item] ?? 0);
        if (max < 1) throw new RuleError(`Il te faut ${itemName(ctx.world, a.item)} dans ton sac pour répondre.`);
        return numberModal('fill', `Fournir combien de ${findItem(ctx.world, a.item)?.name ?? a.item} ?`, `Quantité (de 1 à ${max}, ${a.unitPrice} pièce)`, max, max);
      }
      const max = Math.min(left(a), Math.floor((p.stats[m.currency] ?? 0) / Math.max(1, a.unitPrice)));
      if (max < 1) throw new RuleError(`Il te faut ${money(ctx, m.currency, a.unitPrice)} pour en acheter un.`);
      return numberModal('fill', `Acheter combien de ${findItem(ctx.world, a.item)?.name ?? a.item} ?`, `Quantité (de 1 à ${max}, ${a.unitPrice} pièce)`, max, 1);
    }
    case 'fill': {
      const a = find(st.pick);
      if (a.author === ctx.playerId) throw new RuleError('C’est ta propre annonce.');
      const author = ctx.state.players[a.author];
      if (!author) throw new RuleError('L’auteur de cette annonce a disparu.');
      const n = readNumber(value, left(a));
      const total = n * a.unitPrice;
      const me = nameOf(ctx);
      if (a.kind === 'buy') {
        // Je fournis : mes objets partent, l'argent mis de côté par l'auteur me revient.
        applyAction(ctx, { type: 'item.take', item: a.item, qty: n });
        applyAction(ctx, { type: 'stat.add', stat: m.currency, amount: total });
        a.collect = (a.collect ?? 0) + n;
      } else {
        // J'achète : je paie l'auteur, les objets mis de côté viennent dans mon sac.
        if ((p.stats[m.currency] ?? 0) < total) throw new RuleError(`Il te faut ${money(ctx, m.currency, total)}.`);
        applyAction(ctx, { type: 'stat.add', stat: m.currency, amount: -total });
        applyAction(ctx, { type: 'item.give', item: a.item, qty: n }); // refusé si le sac est plein
        applyAction(ctxFor(ctx, a.author), { type: 'stat.add', stat: m.currency, amount: total });
      }
      a.filled += n;
      if (a.filled >= a.qty) a.closed = true;
      const g = (ctx.state.gazette ??= { since: ctx.now, news: [], acts: {}, names: {} });
      g.sales = (g.sales ?? 0) + total;
      questTag(ctx, 'ad:fill', n);
      ctx.events.push({
        type: 'player.dm',
        player: a.author,
        text: a.kind === 'buy'
          ? `📌 **${me}** répond à ton annonce : ${n} × ${itemName(ctx.world, a.item)} t’attendent (${ctx.building.name} › annonces › Mes annonces).${a.closed ? ' Ton annonce est complète.' : ` Encore ${left(a)} attendus.`}`
          : `📌 **${me}** t’a acheté ${n} × ${itemName(ctx.world, a.item)} : +${money(ctx, m.currency, total)}.${a.closed ? ' Tout est vendu.' : ` Il en reste ${left(a)}.`}`,
      });
      return { notice: a.kind === 'buy' ? `🤝 Tu fournis ${n} × ${itemName(ctx.world, a.item)} à ${a.authorName} : +${money(ctx, m.currency, total)}.` : `🛍️ Tu achètes ${n} × ${itemName(ctx.world, a.item)} à ${a.authorName} pour ${money(ctx, m.currency, total)}.` };
    }
    case 'write': {
      const a = find(value);
      st.pick = a.id;
      return { modal: { verb: 'send', title: `Message à ${a.authorName}`.slice(0, 45), fields: [{ id: 'message', label: 'Ton message', style: 'paragraph', min: 2, max: 300, required: true, value: `Bonjour, je suis intéressé par ton annonce (${findItem(ctx.world, a.item)?.name ?? a.item}).` }] } };
    }
    case 'send': {
      const a = find(st.pick);
      const text = value.trim().slice(0, 300);
      if (text.length < 2) throw new RuleError('Écris un message.');
      ctx.events.push({ type: 'player.dm', player: a.author, text: `✉️ **${nameOf(ctx)}** au sujet de ton annonce (${itemName(ctx.world, a.item)}) :\n> ${text.replace(/\n/g, '\n> ')}\n-# Retrouve-le sur ${ctx.building.name} pour vous arranger (échange, rendez-vous…).` });
      return { notice: `✉️ Message envoyé à ${a.authorName} (s’il accepte les messages privés).` };
    }
    case 'collect': {
      const a = list.find((x) => x.id === value && x.author === ctx.playerId);
      if (!a?.collect) throw new RuleError('Rien à récupérer.');
      const n = a.collect;
      applyAction(ctx, { type: 'item.give', item: a.item, qty: n }); // refusé si le sac est plein
      a.collect = 0;
      return { notice: `📥 Tu récupères ${n} × ${itemName(ctx.world, a.item)}.` };
    }
    case 'withdraw': {
      const a = find(value);
      if (a.author !== ctx.playerId) throw new RuleError('Ce n’est pas ton annonce.');
      close(ctx, m, a);
      return { notice: `🗑️ Annonce retirée.${a.kind === 'buy' && left(a) ? ` ${money(ctx, m.currency, left(a) * a.unitPrice)} te sont rendus.` : ''}${a.collect ? ` ${a.collect} × ${itemName(ctx.world, a.item)} à récupérer.` : ''}` };
    }
  }
  return {};
}
