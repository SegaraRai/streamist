//! The classes of characters that the regular expressions of `packages/core` name.

use icu_properties::{
    CodePointMapData,
    props::{GeneralCategory, GeneralCategoryGroup, Script},
};

fn script(character: char) -> Script {
    CodePointMapData::<Script>::new().get(character)
}

fn category_in(character: char, group: GeneralCategoryGroup) -> bool {
    group.contains(CodePointMapData::<GeneralCategory>::new().get(character))
}

/// `\p{Script=Han}`
pub fn is_han(character: char) -> bool {
    !character.is_ascii() && script(character) == Script::Han
}

/// `[\p{Script=Latin}\p{Script=Greek}]`
pub fn is_accented_script(character: char) -> bool {
    matches!(script(character), Script::Latin | Script::Greek)
}

/// `\p{M}`
pub fn is_mark(character: char) -> bool {
    !character.is_ascii() && category_in(character, GeneralCategoryGroup::Mark)
}

/// `[\p{L}\p{M}\p{N}]`
pub fn is_letter(character: char) -> bool {
    if character.is_ascii() {
        return character.is_ascii_alphanumeric();
    }
    category_in(
        character,
        GeneralCategoryGroup::Letter
            .union(GeneralCategoryGroup::Mark)
            .union(GeneralCategoryGroup::Number),
    )
}

/// Characters within words of scripts that put spaces between them.
pub fn is_spaced(character: char) -> bool {
    if character.is_ascii() {
        return character.is_ascii_alphanumeric();
    }
    matches!(
        script(character),
        Script::Latin | Script::Greek | Script::Cyrillic
    ) || category_in(character, GeneralCategoryGroup::Number)
}

/// `\s` of JavaScript.
pub fn is_space(character: char) -> bool {
    character == '\u{feff}' || (character.is_whitespace() && character != '\u{85}')
}

/// The length of a string in JavaScript.
pub fn utf16_len(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}
