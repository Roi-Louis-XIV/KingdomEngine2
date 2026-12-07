/**
 * Expéditions du Royaume (Louis, 7 décembre : « une petite cinquantaine »). Les 8 premières sont écrites dans
 * royaume.mjs ; celles-ci se placent sur les emplacements choisis par `royaume-sites.ts` (cases atteignables à pied,
 * au-delà de chaque porte, de plus en plus loin). Le niveau, les vivres, l'endurance et la récompense suivent la
 * distance ; l'équipement et la réserve du but suivent le thème.
 *
 * Les rencontres viennent d'un même répertoire (mêmes identifiants partout, pour les quêtes qui les citent).
 */

const arme = { type: 'equipment', slot: 'arme' };
const cape = { type: 'equipment', slot: 'dos' };
const bottes = { type: 'equipment', slot: 'pieds' };

/** Le répertoire des rencontres : (h) => définition, avec les aides de royaume.mjs. */
export function encounterPool(h) {
  const { give, xp, energy, stat } = h;
  const e = (id, name, emoji, chance, text, actions, o = {}) => ({ id, name, emoji, chance, text, actions, ...o });
  return {
    chevres: e('chevres', 'Des chèvres sauvages', '🐐', 16, 'Un troupeau détale sur les rochers ; l’une d’elles s’est blessée. Tu rapportes de la viande et sa peau.', [give('viande', 1), give('peau', 1)]),
    biche: e('biche', 'Une biche', '🦌', 15, 'Une biche boiteuse se laisse approcher, puis s’écroule. Tu rapportes de la viande et sa peau.', [give('viande', 1), give('peau', 1)]),
    ruche: e('ruche', 'Une ruche sauvage', '🐝', 13, 'Tu voles un rayon de miel… et quelques piqûres.', [give('miel', 1), energy(5)]),
    champignons: e('champignons', 'Un cercle de champignons', '🍄', 15, 'Au pied d’un vieux chêne, un cercle de champignons bien fermes. Tu en remplis ta besace.', [give('champignon', 3)]),
    baies: e('baies', 'Des buissons de baies', '🫐', 15, 'Des buissons croulent sous les baies. Tu en manges, et tu en gardes.', [give('baies', 3), energy(-5)]),
    aigle: e('aigle', 'Un nid d’aigle', '🦅', 12, 'Au creux d’un rocher, un nid abandonné : de belles plumes.', [give('plume', 3)]),
    pecheur: e('pecheur', 'Un pêcheur solitaire', '🎣', 16, '« Tu vas loin, toi. » Il partage sa pêche avec toi.', [give('poisson', 2)]),
    prospecteur: e('prospecteur', 'Un vieux prospecteur', '🧔', 13, '« Il fait noir, là où tu vas. Tiens. » Il te tend une torche.', [give('torche', 1)]),
    marchand: e('marchand', 'Un marchand ambulant', '🧳', 14, 'Il te parle des routes de l’Est et t’offre une gourde d’eau.', [give('gourde_eau', 1)]),
    voyageur: e('voyageur', 'Un voyageur fatigué', '🚶', 14, 'Vous faites un bout de route ensemble ; il partage son pain.', [give('pain', 1)]),
    ermite: e('ermite', 'Un ermite', '🧙', 10, 'Il vit seul depuis des années et connaît chaque herbe du pays. Il t’en apprend quelques-unes.', [xp(10), give('herbes', 2)]),
    tresor: e('tresor', 'Un coffret enfoui', '🪙', 8, 'Ton pied heurte un coffret à demi enterré : quelques pièces anciennes.', [give('piece', 2)]),
    'feu-follet': e('feu-follet', 'Un feu follet', '✨', 11, 'Une lueur danse au-dessus de l’eau ; tu la suis… et trouves un éclat brillant dans la vase.', [give('eclat', 1)]),
    source: e('source', 'Une source', '💧', 14, 'Une source fraîche au pied d’un rocher : tu remplis ta gourde et reprends des forces.', [energy(-10)]),
    eboulis: e('eboulis', 'Un éboulis', '🪨', 13, 'Des pierres dévalent la pente : tu t’abrites de justesse.', [energy(8)]),
    brume: e('brume', 'La brume', '🌫️', 13, 'Une brume épaisse tombe ; tu tournes en rond un moment.', [energy(8)]),
    maree: e('maree', 'La marée monte', '🌊', 14, 'Les vagues te coupent la route ; tu fais un long détour par les rochers.', [energy(8)]),
    poussiere: e('poussiere', 'Une tempête de poussière', '🌪️', 14, 'Le sable te fouette le visage ; tu avances à l’aveugle.', [energy(10)]),
    blizzard: e('blizzard', 'Un blizzard', '🌨️', 16, 'Le vent glacé hurle, mais ta cape te protège : tu passes sans t’arrêter.', [], { when: cape, otherwise: { text: 'Le vent te plaque contre la roche ; tu attends qu’il passe, transi. Une cape de voyage t’aurait protégé.', actions: [energy(12)] } }),
    'nuit-froide': e('nuit-froide', 'Une nuit glaciale', '🥶', 14, 'Le froid tombe d’un coup, mais tu t’enroules dans ta cape et dors à poings fermés.', [energy(-5)], { when: cape, otherwise: { text: 'Tu grelottes toute la nuit. Une cape t’aurait gardé au chaud.', actions: [energy(10)] } }),
    sangsues: e('sangsues', 'Des sangsues', '🩸', 18, 'Tu traverses l’eau boueuse : tes bottes de cuir te protègent des sangsues.', [], { when: bottes, otherwise: { text: 'Tu sors de l’eau couvert de sangsues. Beurk. Des bottes t’auraient protégé.', actions: [energy(10)] } }),
    serpent: e('serpent', 'Un serpent', '🐍', 12, 'Un serpent se dresse dans les herbes hautes ; il mord ta botte de cuir et s’enfuit.', [], { when: bottes, otherwise: { text: 'Un serpent te mord la cheville. Rien de grave, mais tu boites un moment. Des bottes t’auraient protégé.', actions: [energy(12)] } }),
    loups: e('loups', 'Une meute de loups', '🐺', 24, 'Les loups encerclent ton campement ; ton arme au poing, tu les repousses. Leur chef s’enfuit en boitant.', [xp(15), give('viande', 2), give('peau', 2)], { when: arme, otherwise: { text: 'Sans arme, tu fuis à toutes jambes et laisses ton sac s’ouvrir dans la neige.', actions: [energy(20)] } }),
    pillards: e('pillards', 'Des pillards', '🗡️', 24, 'Trois pillards te barrent la route ; ton arme les fait reculer, et l’un d’eux lâche sa bourse en fuyant.', [xp(15), stat('ecus', 15)], { when: arme, otherwise: { text: 'Sans arme, tu leur abandonnes ta bourse.', actions: [stat('ecus', -20)] } }),
    sanglier: e('sanglier', 'Un sanglier', '🐗', 18, 'Un sanglier charge ; tu l’esquives et l’abats d’un coup. Belle prise !', [xp(12), give('viande', 2), give('peau', 1)], { when: arme, otherwise: { text: 'Un sanglier charge : tu grimpes dans un arbre et attends qu’il s’éloigne.', actions: [energy(15)] } }),
    ours: e('ours', 'Un ours', '🐻', 16, 'Un ours se dresse devant toi. Tu tiens bon, arme levée : il grogne et repart dans les bois.', [xp(20)], { when: arme, otherwise: { text: 'Un ours ! Tu recules lentement, puis tu cours longtemps.', actions: [energy(25)] } }),
    brigands: e('brigands', 'Des brigands', '🏴', 20, 'Des brigands te tombent dessus ; tu te défends si bien qu’ils s’enfuient en laissant leur butin.', [xp(15), give('piece', 2)], { when: arme, otherwise: { text: 'Les brigands te délestent de ta bourse.', actions: [stat('ecus', -25)] } }),
  };
}

// Les nouvelles expéditions, par porte, de la plus proche à la plus lointaine.
// [id, nom, emoji, description, nom du but, emoji du but, récit à l'arrivée, réserve, rencontres, équipement/objets]
const R = (item, chance, min, max = min) => ({ item, chance, min, max });
const LIST = {
  nord: [
    ['nord-cairn', 'Le cairn du berger', '🗿', 'Les bergers d’autrefois laissaient un cairn là-haut, pour retrouver leur chemin dans le brouillard.', 'Le cairn du berger', '🗿', 'Un tas de pierres plates, et dessous, ce que les bergers y cachaient.', [R('pain', 100, 3), R('peau', 100, 2), R('piece', 60, 1, 3)], ['chevres', 'brume']],
    ['nord-source-chaude', 'La source chaude', '♨️', 'On raconte qu’une source fume en plein hiver, entre deux rochers. Les chasseurs viennent s’y réchauffer.', 'La source chaude', '♨️', 'L’eau fume sous le ciel froid. Autour, les chasseurs ont laissé des affaires.', [R('herbes', 100, 4), R('viande', 100, 2), R('gourde_eau', 80, 1, 2)], ['source', 'chevres']],
    ['nord-tour-guet', 'La tour de guet effondrée', '🗼', 'Une tour de guet surveillait jadis les cols. Elle s’est effondrée, mais sa réserve tient peut-être encore.', 'La tour de guet', '🗼', 'Des pierres taillées partout. Sous l’escalier, une réserve oubliée.', [R('pierre', 100, 10), R('torche', 100, 3), R('corde', 70, 1, 2), R('piece', 60, 2, 4)], ['eboulis', 'aigle']],
    ['nord-grotte-chauves-souris', 'La grotte aux chauves-souris', '🦇', 'Une grotte où personne n’ose entrer : des milliers d’ailes, et au fond, dit-on, un filon.', 'La grotte aux chauves-souris', '🦇', 'Ta torche fait fuir les chauves-souris. Au fond, la roche brille.', [R('minerai', 100, 8), R('minerai_etain', 100, 4), R('eclat', 70, 1, 3)], ['prospecteur', 'eboulis'], { items: { torche: 1 } }],
    ['nord-col-vent', 'Le col du Vent', '🌬️', 'Le seul passage vers les hauts pâturages. Le vent y souffle si fort qu’il arrache les chapeaux.', 'Le col du Vent', '🌬️', 'Au sommet du col, un abri de pierre sèche. Le dernier voyageur y a laissé son paquetage.', [R('peau', 100, 3), R('laine', 100, 6), R('pain_emballe', 80, 2)], ['blizzard', 'chevres', 'aigle']],
    ['nord-lac-gele', 'Le lac gelé', '🧊', 'Un lac de montagne gelé presque toute l’année. Sous la glace, des poissons énormes.', 'Le lac gelé', '🧊', 'Tu perces la glace : les poissons montent d’eux-mêmes à la lumière.', [R('truite', 100, 4), R('brochet', 80, 2), R('carpe_doree', 25, 1)], ['nuit-froide', 'blizzard'], { equip: ['dos'] }],
    ['nord-carriere-anciens', 'La carrière des anciens', '🪨', 'Les bâtisseurs d’autrefois taillaient ici la pierre des châteaux. Des blocs attendent encore.', 'La carrière des anciens', '🪨', 'Des blocs parfaits, taillés il y a des siècles, et des outils rongés de rouille.', [R('roche', 100, 10), R('pierre', 100, 20), R('calcaire', 100, 6), R('pioche', 30, 1)], ['eboulis', 'loups', 'prospecteur']],
    ['nord-nid-aigles', 'Le nid des aigles', '🦅', 'Tout en haut d’une falaise, les aigles royaux font leur nid. Leurs plumes valent de l’or.', 'Le nid des aigles', '🦅', 'Une corniche, un nid immense. Les aigles tournent au-dessus de toi.', [R('plume', 100, 10), R('gemme', 40, 1)], ['aigle', 'eboulis', 'blizzard'], { items: { corde: 1 } }],
    ['nord-monastere', 'Le monastère abandonné', '🛕', 'Des moines vivaient là-haut, loin du monde. Ils sont partis un hiver, laissant leur bibliothèque.', 'Le monastère abandonné', '🛕', 'Le vent siffle dans le cloître. Dans la bibliothèque, des parchemins roulés.', [R('cierge', 100, 4), R('fromage_moines', 100, 2), R('parchemin-plan-eglise', 20, 1), R('parchemin-plan-moulin', 30, 1), R('parchemin-rec-soupe', 40, 1)], ['nuit-froide', 'ermite', 'loups'], { equip: ['dos'] }],
    ['nord-mine-effondree', 'La mine effondrée', '⛏️', 'Une mine d’argent fermée après un éboulement. Les mineurs ont fui en laissant leurs paniers pleins.', 'La mine effondrée', '⛏️', 'Les étais ont tenu. Dans les paniers renversés, le minerai attend.', [R('minerai_argent', 100, 6), R('minerai_or', 60, 2), R('pioche_fer', 25, 1), R('gemme', 40, 1)], ['eboulis', 'loups', 'prospecteur'], { equip: ['arme'], items: { torche: 2 } }],
    ['nord-sommet-geant', 'Le sommet du Géant', '🏔️', 'La plus haute montagne qu’on voie du village. Personne n’en est revenu… ou personne n’y est allé.', 'Le sommet du Géant', '🏔️', 'Le monde entier sous tes pieds. Au sommet, un autel de pierre couvert d’offrandes.', [R('gemme', 100, 2), R('diamant', 40, 1), R('lingot_or', 60, 1, 2), R('piece', 100, 5, 10)], ['blizzard', 'nuit-froide', 'loups', 'eboulis'], { equip: ['arme', 'dos'] }],
  ],
  sud: [
    ['sud-cabane-passeur', 'La cabane du passeur', '🛶', 'Le passeur faisait traverser la lagune. Sa cabane est vide depuis l’automne.', 'La cabane du passeur', '🛶', 'Une barque retournée, des filets, une marmite encore accrochée.', [R('corde', 100, 2), R('poisson', 100, 4), R('planche', 100, 6)], ['pecheur', 'maree']],
    ['sud-dunes', 'Les dunes blanches', '🏖️', 'Au bord de la mer, des dunes de sable blanc où le vent dépose ce que la mer rejette.', 'Les dunes blanches', '🏖️', 'Entre les dunes, des épaves et des coquillages : la mer a été généreuse.', [R('planche', 100, 8), R('corde', 80, 1, 2), R('piece', 60, 1, 3), R('bouteille_vin', 40, 1)], ['maree', 'pecheur']],
    ['sud-phare', 'Le phare éteint', '🗼', 'Le phare ne s’allume plus depuis des années. Les navires se sont fracassés sur les récifs.', 'Le phare éteint', '🗼', 'Tu montes l’escalier en colimaçon. En haut, la lanterne… et les affaires du gardien.', [R('torche', 100, 4), R('charbon', 100, 4), R('corde', 100, 2), R('carte_tresor', 30, 1)], ['maree', 'brume'], { items: { torche: 1 } }],
    ['sud-village-pecheurs', 'Le village de pêcheurs déserté', '🏚️', 'Un hameau de pêcheurs vidé en une nuit. Personne ne sait pourquoi.', 'Le village déserté', '🏚️', 'Les portes battent au vent. Dans les maisons, tout est resté en place.', [R('poisson', 100, 6), R('anguille', 80, 2), R('corde', 100, 2), R('planche', 100, 10), R('parchemin-plan-port', 30, 1)], ['brume', 'pecheur', 'feu-follet']],
    ['sud-rochers-phoques', 'Les rochers aux phoques', '🦭', 'Des rochers couverts de phoques qui se chauffent au soleil, loin au sud.', 'Les rochers aux phoques', '🦭', 'Les phoques te regardent, curieux. Entre les rochers, des crabes et des coquillages.', [R('ecrevisses', 100, 6), R('poisson', 100, 4), R('plume', 100, 4)], ['maree', 'pecheur']],
    ['sud-crique-contrebandiers', 'La crique des contrebandiers', '🏴‍☠️', 'Une crique cachée où les contrebandiers déchargeaient leurs tonneaux. Ils y reviennent parfois.', 'La crique des contrebandiers', '🏴‍☠️', 'Des tonneaux dans une grotte, à moitié pleins. Les contrebandiers ne sont pas loin.', [R('bouteille_vin', 100, 3), R('whisky', 60, 1), R('epices', 100, 3), R('piece', 100, 3, 6)], ['brigands', 'maree'], { equip: ['arme'] }],
    ['sud-ilot-mouettes', 'L’îlot aux mouettes', '🐦', 'À marée basse, un chemin de sable mène à un îlot couvert de mouettes.', 'L’îlot aux mouettes', '🐦', 'Des milliers de mouettes, des œufs partout, et une barque échouée.', [R('oeuf', 100, 6), R('plume', 100, 6), R('planche', 100, 4)], ['maree', 'aigle']],
    ['sud-salines', 'Les salines', '🧂', 'Des bassins d’eau salée que plus personne n’entretient. Le sel s’y est accumulé en croûtes épaisses.', 'Les salines', '🧂', 'Des croûtes de sel brillent au soleil. Dans la cabane du saunier, des réserves.', [R('epices', 100, 4), R('herbes', 100, 4), R('anguille', 80, 2)], ['sangsues', 'feu-follet'], { equip: ['pieds'] }],
    ['sud-grotte-marine', 'La grotte marine', '🌊', 'Une grotte dans la falaise, accessible seulement à marée basse. On y entend la mer gronder.', 'La grotte marine', '🌊', 'L’eau ruisselle sur les parois. Au fond, sur une corniche, un coffre.', [R('gemme', 60, 1), R('piece', 100, 4, 8), R('carte_tresor', 40, 1)], ['maree', 'brume'], { items: { corde: 1, torche: 1 } }],
    ['sud-galion', 'L’épave du galion', '⚓', 'Un grand galion s’est échoué au large, sur un banc de sable. Sa cale serait pleine d’or.', 'L’épave du galion', '⚓', 'La coque gigantesque penche sur le sable. Dans la cale inondée, des coffres.', [R('lingot_or', 100, 2), R('piece', 100, 8, 14), R('bouteille_vin', 100, 4), R('parchemin-plan-port', 40, 1), R('diamant', 20, 1)], ['maree', 'brigands', 'sangsues'], { equip: ['arme'], items: { corde: 2 } }],
    ['sud-lagune', 'La lagune aux flamants', '🦩', 'Loin au sud, une lagune peuplée d’oiseaux roses. Les anciens disaient que c’était la fin du monde.', 'La lagune aux flamants', '🦩', 'Des oiseaux roses à perte de vue, une eau tiède, et sur la rive, un camp abandonné.', [R('plume', 100, 8), R('poisson', 100, 6), R('anguille', 100, 3), R('carpe_doree', 50, 1)], ['sangsues', 'feu-follet', 'serpent'], { equip: ['pieds'] }],
  ],
  est: [
    ['est-relais', 'Le relais des marchands', '🏕️', 'Un ancien relais où les caravanes faisaient halte. Il en reste des écuries et des greniers.', 'Le relais des marchands', '🏕️', 'Les écuries sont vides, mais les greniers ont gardé quelques sacs.', [R('farine', 100, 2), R('orge', 100, 4), R('epices', 80, 1, 2)], ['marchand', 'voyageur']],
    ['est-vieux-puits', 'Le vieux puits', '🪣', 'Au milieu des collines sèches, un puits de pierre. On raconte qu’on y a jeté des trésors.', 'Le vieux puits', '🪣', 'Tu remontes le seau : de l’eau claire… et quelque chose qui brille au fond.', [R('eau_potable', 100, 3), R('piece', 100, 2, 4), R('eclat', 60, 1)], ['poussiere', 'source']],
    ['est-vignes', 'Les vignes sauvages', '🍇', 'Sur les coteaux, des vignes retournées à l’état sauvage. Les raisins y sont petits mais sucrés.', 'Les vignes sauvages', '🍇', 'Des grappes partout, et un pressoir oublié sous un appentis.', [R('raisin', 100, 8), R('bouteille_vin', 70, 1, 2)], ['baies', 'serpent']],
    ['est-champ-bataille', 'Le champ de bataille oublié', '⚔️', 'Une grande bataille eut lieu ici, avant le Royaume. Les armes rouillent encore dans l’herbe.', 'Le champ de bataille', '⚔️', 'Des casques rouillés, des boucliers fendus… et quelques lames encore bonnes.', [R('lingot', 100, 3), R('epee_courte', 40, 1), R('banniere', 50, 1), R('piece', 100, 2, 5)], ['brume', 'pillards']],
    ['est-tour-mage', 'La tour du mage', '🗼', 'Une tour noire sur une colline. Le mage qui l’habitait a disparu ; ses fioles sont restées.', 'La tour du mage', '🗼', 'Des fioles, des grimoires moisis, des cristaux sur les étagères.', [R('eclat_poli', 100, 2), R('gemme', 60, 1), R('absinthe', 50, 1), R('parchemin-rec-corde', 40, 1)], ['feu-follet', 'ermite']],
    ['est-arenes', 'Les arènes de pierre', '🏟️', 'Des gradins de pierre au milieu de nulle part. Qui venait combattre ici ?', 'Les arènes de pierre', '🏟️', 'Le sable de l’arène est encore là. Dans les loges, des offrandes aux vainqueurs.', [R('piece', 100, 4, 6), R('blason', 60, 1), R('statue', 25, 1)], ['pillards', 'poussiere', 'brigands']],
    ['est-nomades', 'Le camp des nomades', '⛺', 'Des nomades passent l’hiver sur les plateaux. Ils échangent volontiers avec les voyageurs.', 'Le camp des nomades', '⛺', 'Les nomades sont partis plus loin. Ils ont laissé de quoi remercier ceux qui suivraient.', [R('epices', 100, 4), R('drap', 100, 2), R('cuir', 100, 2), R('laine', 100, 4)], ['marchand', 'voyageur', 'poussiere']],
    ['est-falaises-rouges', 'Les falaises rouges', '🧱', 'Des falaises couleur de rouille, creusées de grottes. L’argile y est la meilleure du pays.', 'Les falaises rouges', '🧱', 'Tu descends en rappel jusqu’aux grottes : argile fine et cristaux.', [R('argile', 100, 12), R('calcaire', 100, 6), R('gemme', 30, 1)], ['eboulis', 'aigle'], { items: { corde: 1 } }],
    ['est-mine-or', 'La mine d’or abandonnée', '💰', 'Une mine d’or abandonnée après la ruée. Ceux qui y sont retournés ne parlent pas de ce qu’ils ont vu.', 'La mine d’or abandonnée', '💰', 'Des wagonnets renversés, des pépites dans la poussière.', [R('minerai_or', 100, 4), R('lingot_or', 50, 1), R('pioche_bronze', 40, 1)], ['eboulis', 'brigands', 'prospecteur'], { equip: ['arme'], items: { torche: 1 } }],
    ['est-repaire-brigands', 'Le repaire des brigands', '🗡️', 'Les brigands qui détroussent les caravanes ont leur repaire sur les plateaux. Leur butin y dort.', 'Le repaire des brigands', '🗡️', 'Le repaire est vide : les brigands sont en chasse. Leur butin, lui, est là.', [R('piece', 100, 8, 12), R('lingot_argent', 60, 2), R('epices', 100, 4), R('carte_tresor', 40, 1)], ['brigands', 'pillards'], { equip: ['arme'] }],
    ['est-cite-oubliee', 'La cité oubliée', '🏛️', 'Bien au-delà des plateaux, les ruines d’une cité plus ancienne que tous les royaumes.', 'La cité oubliée', '🏛️', 'Des colonnes renversées, des mosaïques, et un trésor que le temps a épargné.', [R('lingot_or', 100, 2), R('diamant', 30, 1), R('statue', 60, 1), R('parchemin-plan-eglise', 30, 1), R('parchemin-plan-taverne', 40, 1)], ['poussiere', 'pillards', 'brigands', 'serpent'], { equip: ['arme', 'pieds'] }],
  ],
  ouest: [
    ['ouest-clairiere-fees', 'La clairière des fées', '🍄', 'Une clairière où les champignons poussent en cercles parfaits. Les enfants disent que les fées y dansent.', 'La clairière des fées', '🍄', 'Des cercles de champignons, des fleurs partout, et un silence étrange.', [R('champignon', 100, 8), R('herbes', 100, 4), R('miel', 50, 1)], ['champignons', 'feu-follet']],
    ['ouest-moulin-eau', 'Le moulin à eau en ruine', '💧', 'Au bord d’un ruisseau, un moulin à eau dont la roue ne tourne plus.', 'Le moulin à eau', '💧', 'La roue est brisée, mais le grenier a gardé quelques sacs de grain.', [R('farine', 100, 3), R('gerbe', 100, 6), R('planche', 100, 6), R('parchemin-plan-moulin', 25, 1)], ['biche', 'baies']],
    ['ouest-cercle-pierres', 'Le cercle de pierres', '🪨', 'De grandes pierres dressées en cercle, au cœur des bois. Personne ne sait qui les a levées.', 'Le cercle de pierres', '🪨', 'Au centre du cercle, des offrandes laissées par des voyageurs.', [R('piece', 100, 2, 4), R('eclat', 100, 2), R('cierge', 100, 2)], ['brume', 'ermite']],
    ['ouest-bucheron-disparu', 'La cabane du bûcheron disparu', '🪓', 'Un bûcheron est parti couper du bois un matin, et n’est jamais revenu. Sa cabane est toujours là.', 'La cabane du bûcheron', '🪓', 'Une hache plantée dans le billot, du bois bien rangé… et pas âme qui vive.', [R('buche_chene', 100, 8), R('buche_bouleau', 100, 6), R('hache_fer', 30, 1)], ['sanglier', 'biche']],
    ['ouest-etang', 'L’étang aux grenouilles', '🐸', 'Un étang caché sous les saules, où les grenouilles chantent si fort qu’on ne s’entend plus.', 'L’étang aux grenouilles', '🐸', 'Des nénuphars, des roseaux, et des poissons qui sautent.', [R('carpe_doree', 40, 1), R('poisson', 100, 4), R('herbes', 100, 4)], ['sangsues', 'feu-follet'], { equip: ['pieds'] }],
    ['ouest-if-sacre', 'Le vieil if sacré', '🌲', 'Un if millénaire que les anciens vénéraient. Son bois fait les meilleurs arcs.', 'Le vieil if sacré', '🌲', 'Un arbre noueux, immense. Au pied, des branches tombées : un bois parfait.', [R('bois_noble', 100, 8), R('branche', 100, 6), R('fleche', 100, 10)], ['ermite', 'biche', 'loups']],
    ['ouest-sorciere', 'La hutte de la sorcière', '🧙', 'Une hutte au fond des marais de l’Ouest. La sorcière est partie, ses potions sont restées.', 'La hutte de la sorcière', '🧙', 'Des bocaux étranges, des herbes qui sèchent, un chaudron encore tiède.', [R('herbes', 100, 8), R('armoise', 100, 4), R('flasque_hydromel', 80, 2), R('parchemin-rec-soupe', 40, 1)], ['feu-follet', 'sangsues', 'brume']],
    ['ouest-pont-trolls', 'Le pont des trolls', '🌉', 'Un vieux pont de pierre sur la rivière. Il paraît qu’un péage y est réclamé par des brutes.', 'Le pont des trolls', '🌉', 'Sous l’arche, le repaire des brutes : le produit de leur péage.', [R('piece', 100, 6, 10), R('lingot', 100, 2), R('parchemin-plan-pont', 35, 1)], ['brigands', 'sanglier'], { equip: ['arme'] }],
    ['ouest-foret-petrifiee', 'La forêt pétrifiée', '🪵', 'Des arbres changés en pierre, si anciens qu’on y voit encore l’écorce.', 'La forêt pétrifiée', '🪵', 'Des troncs de pierre luisante ; entre leurs racines, des cristaux.', [R('roche', 100, 10), R('gemme', 60, 1), R('eclat_poli', 100, 2)], ['ours', 'brume', 'eboulis']],
    ['ouest-cerf-blanc', 'Le sanctuaire du cerf blanc', '🦌', 'Un cerf blanc vit au plus profond des bois. Le voir porte bonheur, dit-on.', 'Le sanctuaire du cerf blanc', '🦌', 'Le cerf blanc te regarde un long moment, puis s’éloigne. À ses pieds, des offrandes.', [R('miel', 100, 3), R('piece', 100, 3, 5), R('gemme', 40, 1)], ['biche', 'ours', 'ruche'], { equip: ['arme'] }],
    ['ouest-coeur-foret', 'Le cœur de la forêt', '🌳', 'Au centre des grandes forêts, des arbres si hauts qu’il fait nuit en plein jour. Rien n’y est jamais coupé.', 'Le cœur de la forêt', '🌳', 'Des géants de bois, des mousses épaisses, et un tronc creux où dort un trésor.', [R('buche_chene', 100, 15), R('bois_noble', 100, 10), R('diamant', 25, 1), R('lingot_or', 50, 1)], ['ours', 'loups', 'nuit-froide', 'sanglier'], { equip: ['arme', 'dos'] }],
  ],
};

/** Direction (8 points) de a vers b. */
function towards(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const ns = dy < -Math.abs(dx) / 2 ? 'nord' : dy > Math.abs(dx) / 2 ? 'sud' : '';
  const ew = dx > Math.abs(dy) / 2 ? 'est' : dx < -Math.abs(dy) / 2 ? 'ouest' : '';
  const dir = ns && ew ? `${ns}-${ew}` : ns || ew || 'nord';
  return `au ${dir}`;
}

/**
 * Construit les expéditions sur les emplacements calculés. `taken` : buts déjà utilisés (on évite d'en mettre deux
 * côte à côte). `h` : aides de royaume.mjs (exp, give, xp, stat, energy, loot) et HUB.
 */
export function moreExpeditions(sites, taken, h) {
  const pool = encounterPool(h);
  const out = [];
  for (const [dir, list] of Object.entries(LIST)) {
    const free = sites[dir].sites.filter((s) => taken.every((t) => Math.abs(t.x - s.x) + Math.abs(t.y - s.y) >= 4));
    list.forEach(([id, name, emoji, description, destName, destEmoji, text, stock, encs, o = {}], i) => {
      const s = free[Math.min(i, free.length - 1)];
      if (!s || i >= free.length) return;
      // Plus c'est loin, plus il faut de niveau, de vivres et d'endurance, et plus ça rapporte.
      const tier = s.d < 10 ? 1 : s.d < 18 ? 2 : s.d < 28 ? 3 : 4;
      const level = [1, 1 + (i % 2), 2 + (i % 2), 3 + (i % 2)][tier - 1];
      const start = sites[dir].start;
      out.push(
        h.exp(dir, id, name, emoji, description, `Atteindre ${destName.charAt(0).toLowerCase() + destName.slice(1)}, ${towards(start, s)}.`, start,
          { x: s.x, y: s.y, name: destName, emoji: destEmoji, text, actions: [h.xp([30, 60, 100, 160][tier - 1]), ...(tier > 1 ? [h.stat('ecus', [0, 20, 40, 80][tier - 1])] : [])], stock: stock.filter((r) => r.chance > 0) },
          { level, vivres: [2, 3, 4, 6][tier - 1], energy: [10, 12, 15, 20][tier - 1], arme: o.equip?.includes('arme'), equipment: (o.equip ?? []).filter((x) => x !== 'arme'), items: o.items, encounters: encs.map((k) => pool[k]).filter(Boolean) }),
      );
    });
  }
  return out;
}
