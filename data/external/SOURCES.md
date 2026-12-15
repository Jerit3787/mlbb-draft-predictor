# External data sources

## `liquipedia_mpl_drafts.csv`

- **Dataset:** MLBB MPL Drafts (PH, ID, MY S16–S18) — one row per professional game with league, season, page, date, game number, teams, length, `blue_win`, five picks and five bans per side.
- **CSV mirror:** https://raw.githubusercontent.com/RynLarps/mlbb-draft-predictor/main/data/drafts.csv
- **Mirror repository:** https://github.com/RynLarps/mlbb-draft-predictor
- **Original source:** Liquipedia Mobile Legends — https://liquipedia.net/mobilelegends
- **License:** CC BY-SA 3.0 (https://creativecommons.org/licenses/by-sa/3.0/)
- **Retrieved:** 2026-12-15
- **Size / SHA-256:** 415,547 bytes, 1,621 lines (header + 1,620 games), `sha256:1b926cfc2e580dbc196ed7a5691f7f3e323099042472d81073027f31718f7bdc`

### Required attribution

- `Pro draft data from Liquipedia Mobile Legends (https://liquipedia.net/mobilelegends), CC BY-SA 3.0.`
- `CSV mirror: RynLarps/mlbb-draft-predictor (GitHub).`
- Not affiliated with Moonton or Team Liquid.

### Known limitations

- Picks and bans are per-side lists; there is **no chronological pick/ban order**.
- 13 of 1,620 rows fail validation (8 pick-and-ban conflicts, 3 duplicate bans within one side, 2 duplicate picks within one side) and are dropped by `pipeline/liquipedia.py`.
- Duplicate bans across opposing teams are valid (blind ranked bans) and are kept.
- One ban entry (`val`) does not resolve to a known hero and is omitted from hero ban counts; it does not drop its game.
- 16 of the 133 current heroes never appear in these pro picks: 15 never appear in any pick or ban, while Natalia appears only as a ban. They rely on the current Mythic prior for hero strength in the model.
