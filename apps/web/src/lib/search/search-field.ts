/** Focuses the search input and selects its current text so typing replaces it. */
export function focusSearchField(field: HTMLInputElement) {
  field.focus();
  field.select();
}
