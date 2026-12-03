const CORRECTIONS = [
  [/\bsa va\b/gi, 'ça va'],
  [/\bcest\b/gi, "c’est"],
  [/\bjai\b/gi, "j’ai"],
  [/\bj ai\b/gi, "j’ai"],
  [/\bparceque\b/gi, 'parce que'],
  [/\bs il vous plait\b/gi, "s’il vous plaît"],
  [/\bs il te plait\b/gi, "s’il te plaît"],
  [/\bsvp\b/gi, "s’il vous plaît"],
  [/\bstp\b/gi, "s’il te plaît"],
  [/\bmerci davance\b/gi, "merci d’avance"],
  [/\ba bientot\b/gi, "à bientôt"],
  [/\bdesoler\b/gi, 'désolé'],
  [/\bprobleme\b/gi, 'problème'],
  [/\brecu\b/gi, 'reçu'],
  [/\bconnexion internet\b/gi, 'connexion Internet'],
  [/\bwhatsapp\b/gi, 'WhatsApp'],
  [/\bfacebook\b/gi, 'Facebook'],
];

export const SUPPORT_REWRITE_OPTIONS = Object.freeze([
  { id: 'correct', label: 'Corriger' },
  { id: 'professional', label: 'Professionnel' },
  { id: 'friendly', label: 'Chaleureux' },
  { id: 'simple', label: 'Simple' },
  { id: 'short', label: 'Court' },
  { id: 'detailed', label: 'Détaillé' },
  { id: 'promotional', label: 'Promotionnel' },
  { id: 'summary', label: 'Résumer' },
]);

function tidy(text) {
  let value = String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').replace(/\s+([,.;!?])/g, '$1').trim())
    .join('\n')
    .replace(/([,;!?])(?=\S)/g, '$1 ')
    .trim();
  value = value.replace(/^([a-zà-ÿ])/u, (letter) => letter.toLocaleUpperCase('fr-FR'));
  if (value && !/[.!?…]$/.test(value)) value += '.';
  return value;
}

function correctFrench(text) {
  let value = String(text || '').trim();
  for (const [pattern, replacement] of CORRECTIONS) value = value.replace(pattern, replacement);
  value = value.replace(/\bca va\b/gi, 'ça va');
  value = value.replace(/\bje vous remercie d avance\b/gi, "je vous remercie d’avance");
  value = value.replace(/\s{2,}/g, ' ');
  return tidy(value);
}

function capWords(text, maximum = 48) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (words.length <= maximum) return tidy(words.join(' '));
  return tidy(words.slice(0, maximum).join(' ').replace(/[,.!?;:]?$/, '') + '…');
}

function distinctSentences(text) {
  const sentences = String(text || '').split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);
  return [...new Set(sentences)];
}

export function reformulateSupportMessage(input, style = 'correct') {
  const original = String(input || '').trim();
  if (!original) return '';
  const corrected = correctFrench(original);

  switch (style) {
    case 'professional': {
      let value = corrected;
      const substitutions = [
        [/\bSalut\b/gi, 'Bonjour'],
        [/\bCoucou\b/gi, 'Bonjour'],
        [/\bça marche\b/gi, "c’est bien noté"],
        [/\bpas de souci\b/gi, 'aucun problème'],
        [/\bje vais voir\b/gi, 'je vais vérifier cela'],
        [/\bon va\b/gi, 'nous allons'],
      ];
      for (const [pattern, replacement] of substitutions) value = value.replace(pattern, replacement);
      return tidy(value);
    }
    case 'friendly': {
      let value = corrected;
      if (!/^(bonjour|bonsoir|salut|hello)\b/i.test(value)) value = 'Bonjour, ' + value.charAt(0).toLocaleLowerCase('fr-FR') + value.slice(1);
      if (!/(merci|bonne journée|belle journée|à bientôt)[.!…]?$/i.test(value)) value = value.replace(/[.!…]?$/, '') + '\n\nMerci pour votre confiance et votre patience.';
      return value;
    }
    case 'simple': {
      let value = corrected;
      const substitutions = [
        [/\bnéanmoins\b/gi, 'mais'],
        [/\bcependant\b/gi, 'mais'],
        [/\bprocéder à(?=\s|$)/gi, 'faire'],
        [/\beffectuer\b/gi, 'faire'],
        [/\bau préalable\b/gi, 'avant'],
        [/\bdans les meilleurs délais\b/gi, 'rapidement'],
        [/\bultérieurement\b/gi, 'plus tard'],
      ];
      for (const [pattern, replacement] of substitutions) value = value.replace(pattern, replacement);
      return tidy(value);
    }
    case 'short':
      return capWords(corrected.replace(/\b(en fait|juste|je voulais simplement vous informer que|je tiens à vous préciser que)\b[, ]*/gi, '').replace(/\s+/g, ' '), 42);
    case 'detailed':
      return 'Voici une version plus détaillée, en conservant les informations de ton message :\n\n' + corrected;
    case 'promotional': {
      const body = corrected.replace(/^bonjour[,! ]*/i, '').replace(/[.!…]?$/, '');
      return 'Découvrez cette possibilité :\n\n' + body + '.\n\nContactez-nous pour obtenir davantage d’informations.';
    }
    case 'summary': {
      const sentences = distinctSentences(corrected);
      return capWords((sentences.slice(0, 2).join(' ') || corrected), 48);
    }
    case 'correct':
    default:
      return corrected;
  }
}
