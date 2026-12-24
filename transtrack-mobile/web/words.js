// The language of the app. Texts are written in Hungarian all over the code; en.json gives the English for each.
// Swift and Kotlin read the same list, so both apps and the map always say the same.
const english = await fetch('/en.json').then((r) => r.json());

export let lang = 'hu', clock, dateFmt, day, collator;
let region = 'hu-HU';

/** Hungarian stays as it is. `{}` in the text stands for the values, in order. */
export function say(text, ...values) {
  const words = lang === 'en' ? english[text] ?? text : text;
  let i = 0;
  return values.length ? words.replace(/\{\}/g, () => values[i++]) : words;
}
/** For a ready-made message with numbers in it, such as an error from the Rust side. */
export function said(text) {
  const values = [];
  const pattern = text.replace(/\d+(:\d+)?/g, (n) => { values.push(n); return '{}'; });
  return lang === 'en' && english[pattern] ? say(pattern, ...values) : say(text);
}
export const num = (x, d = 0) => (+x.toFixed(d) || 0).toLocaleString(region, { maximumFractionDigits: d, minimumFractionDigits: d });

export function speak(name) {
  lang = name === 'en' ? 'en' : 'hu';
  region = lang === 'en' ? 'en-GB' : 'hu-HU';
  document.documentElement.lang = lang;
  const at = { timeZone: 'Europe/Budapest', hour: '2-digit', minute: '2-digit' };
  clock = new Intl.DateTimeFormat(region, at);
  dateFmt = new Intl.DateTimeFormat(region, { ...at, month: 'long', day: 'numeric' });
  day = new Intl.DateTimeFormat(region, { timeZone: 'Europe/Budapest', dateStyle: 'short' });
  // Names of places and lines are Hungarian in either language.
  collator = new Intl.Collator('hu', { numeric: true });
}
speak(new URLSearchParams(location.search).get('lang'));
