// Making elements. Names, titles and texts of others are only ever put in as text, never as HTML.

/**
 * `el('button', { class: 'main', onclick: f, 'aria-pressed': 'true' }, 'Choose')`. A function is a listener; `null`,
 * `undefined` and `false` leave an attribute or a child out, and `true` is an attribute without a value.
 */
export function el(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) setAttribute(element, name, value);
  element.append(...present(children));
  return element;
}

const isPresent = (value) => value !== null && value !== undefined && value !== false;
const present = (children) => children.flat().filter(isPresent);

function setAttribute(element, name, value) {
  if (typeof value === 'function') element.addEventListener(name.slice('on'.length), value);
  else if (value === true) element.setAttribute(name, '');
  else if (isPresent(value)) element.setAttribute(name, value);
}

/** Puts these in the place of all that an element has. */
export function fill(element, ...children) {
  element.replaceChildren(...present(children));
}

/** A link to another site or page of the web, in a tab of its own that knows nothing of this one. */
export const outside = (url, text) => el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text);

/** A button with the key that does the same. */
export const keyed = (text, key) => [text, el('kbd', { 'aria-hidden': 'true' }, key)];

/** Tells a screen reader what happened. */
export function say(text) {
  document.getElementById('said').textContent = text;
}

/** Whether the person is typing: then a letter is a letter. */
export const isTyping = (target) => target.closest?.('input, textarea, select') !== null;

/** Settles when the browser has painted what the page has now. */
export const painted = () =>
  new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
