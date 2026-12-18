-- Quién le regala a quién. giver = el que sorteó, receiver = su amigo secreto.
CREATE TABLE IF NOT EXISTS asignaciones (
  giver    TEXT    PRIMARY KEY,
  receiver TEXT    NOT NULL,
  t        INTEGER NOT NULL
);
