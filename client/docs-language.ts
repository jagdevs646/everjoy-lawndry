import { currentLanguage, initializeLanguage, languages, setLanguage, subscribeLanguage, translate } from './i18n';
import '@fontsource-variable/noto-sans-devanagari/index.css';
import './styles/docs-language.css';

// The download page and printed guides are static HTML. Keep their content and links
// available in English before JavaScript loads, then update only the authored text.
const textNodes: { node: Text; message: string; original: string; leading: string; trailing: string }[] = [];
const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
  acceptNode(node) {
    return node.parentElement?.closest('script, style, pre, code, svg') || !node.textContent?.trim()
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
  },
});
while (walker.nextNode()) {
  const node = walker.currentNode as Text;
  const raw = node.data;
  textNodes.push({
    node, original: raw, message: raw.trim().replace(/\s+/g, ' '),
    leading: raw.match(/^\s*/)?.[0] ?? '', trailing: raw.match(/\s*$/)?.[0] ?? '',
  });
}
const attributes = [...document.querySelectorAll('[aria-label], [alt]')].flatMap(node =>
  ['aria-label', 'alt'].flatMap(name => node.hasAttribute(name) ? [{ node, name, message: node.getAttribute(name)! }] : []),
);
const title = document.title;
const picker = document.createElement('label');
picker.className = 'docs-language';
const caption = document.createElement('span');
const select = document.createElement('select');
for (const [code, language] of Object.entries(languages)) {
  const option = new Option(language.name, code);
  option.lang = code;
  option.dir = language.direction;
  select.add(option);
}
picker.append(caption, select);
document.querySelector('header.g-top')?.append(picker);
function update() {
  document.title = translate(title);
  for (const { node, message, original, leading, trailing } of textNodes) {
    const text = translate(message);
    node.data = text === message ? original : leading + text + trailing;
  }
  for (const { node, name, message } of attributes) node.setAttribute(name, translate(message));
  select.value = currentLanguage();
  caption.textContent = translate('Language');
}
select.addEventListener('change', () => void setLanguage(select.value).catch(update));
subscribeLanguage(update);
update();
void initializeLanguage();
