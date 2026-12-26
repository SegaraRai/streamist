/** Goes to the search field with the last search selected, so that typing replaces it. */
export function focusSearchField(field: HTMLInputElement) {
  field.focus();
  field.select();
}
