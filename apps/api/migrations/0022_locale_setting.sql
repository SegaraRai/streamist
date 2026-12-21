-- An account's language is a supported language subtag or 'auto', which follows each device's
-- language. Accounts keep the language they had; new ones are created with 'auto'.
UPDATE users
SET locale = CASE
  WHEN lower(locale) = 'ja' OR lower(locale) LIKE 'ja-%' OR lower(locale) LIKE 'ja\_%' ESCAPE '\' THEN 'ja'
  WHEN lower(locale) = 'en' OR lower(locale) LIKE 'en-%' OR lower(locale) LIKE 'en\_%' ESCAPE '\' THEN 'en'
  ELSE 'auto'
END;
