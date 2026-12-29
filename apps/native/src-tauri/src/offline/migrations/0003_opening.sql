-- Stores the most recent player `OpenMessage` so headless playback can resume without a page.
CREATE TABLE opening (
  only INTEGER PRIMARY KEY CHECK (only = 0),
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  message TEXT NOT NULL
);
