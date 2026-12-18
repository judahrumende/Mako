export function el(tag, className, ...children) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  item.append(...children.filter(child => child !== null && child !== undefined));
  return item;
}
