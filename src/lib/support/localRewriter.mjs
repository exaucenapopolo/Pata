export const SUPPORT_REWRITE_OPTIONS = [
  { value: 'clear', label: 'Plus clair' },
  { value: 'polite', label: 'Plus poli' },
  { value: 'concise', label: 'Plus concis' },
];

function capitalize(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  return text.charAt(0).toLocaleUpperCase('fr-FR') + text.slice(1);
}

export function reformulateSupportMessage(source, option = 'clear') {
  let value = String(source || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
  if (!value) return '';

  if (option === 'concise') {
    value = value
      .replace(/\b(j'aimerais|je voudrais|je souhaiterais)\b/gi, 'je veux')
      .replace(/\b(s'il vous plaît|s'il te plaît|svp)\b/gi, '')
      .replace(/\b(en fait|vraiment|juste)\b/gi, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/ +([,.;!?])/g, '$1');
  } else if (option === 'polite') {
    value = value
      .replace(/\bsvp\b/gi, 's’il vous plaît')
      .replace(/\bça\b/gi, 'cela')
      .replace(/\bje veux\b/gi, 'je souhaiterais')
      .replace(/\btu peux\b/gi, 'pourriez-vous');
    if (!/^(bonjour|bonsoir|salut)\b/i.test(value)) value = 'Bonjour, ' + value;
  } else {
    value = value
      .replace(/\bsvp\b/gi, 's’il vous plaît')
      .replace(/\bça\b/gi, 'cela')
      .replace(/\bpb\b/gi, 'problème')
      .replace(/\bbug\b/gi, 'dysfonctionnement');
  }

  value = value
    .split('\n')
    .map((line) => capitalize(line))
    .join('\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  if (value && !/[.!?…]$/.test(value)) value += '.';
  return value;
}
