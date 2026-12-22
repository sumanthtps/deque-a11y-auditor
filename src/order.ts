const squash = (value) => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const area = (box) => (box.right - box.left) * (box.bottom - box.top);
const contains = (outer, inner) => outer.left <= inner.left + 1 && outer.top <= inner.top + 1 && outer.right >= inner.right - 1
  && outer.bottom >= inner.bottom - 1 && area(outer) > area(inner) * 1.2;

// Announcements such as "main", "Demo site menu navigation", or "1 of 2" describe structure, not content.
const structure = /^(?:(?:empty )?(?:group|list)|main|banner|search|article|region|form|table|complementary|content information|\d+ of \d+|.*\b(?:navigation|banner|complementary|carousel|slide))$/i;

// Regions, lists, and their ends are announced too, but only the content inside them has a place in the order.
export function contentItems(items) {
  return items.filter((item, index: number) => item.box && squash(item.text) && !structure.test(item.text.replace(/\s+/g, " ").trim()) && !/^end of\b/i.test(item.phrase) && !item.pinned
    && !(items[index + 1]?.box && contains(item.box, items[index + 1].box)));
}

// Moving to the top of the next column is normal. Moving back within a column or a row is not.
export function findJumps(items) {
  const content = contentItems(items);
  return content.slice(1).flatMap((item, index: number) => {
    const previous = content[index];
    const [a, b] = [previous.box, item.box];
    const sameRow = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >= Math.min(a.bottom - a.top, b.bottom - b.top) / 2;
    const beside = item.rtl ? b.left >= a.right - 2 : b.right <= a.left + 2;
    const above = b.bottom <= a.top + 2 && Math.min(a.right, b.right) > Math.max(a.left, b.left);
    return above || (sameRow && beside) ? [{ previous, item, above }] : [];
  });
}
