# MPL ID data quality report

- Generated: 2026-12-04T14:43:09+07:00
- Season: 18
- Source: https://id-mpl.com

| table | rows | fields with blanks |
| --- | --- | --- |
| mpl-drafts.csv | 2150 | - |
| mpl-game-players.csv | 2150 | `hero_id`=929 |
| mpl-games.csv | 215 | - |
| mpl-head-to-head.csv | 43 | - |
| mpl-hero-matchups.csv | 3976 | - |
| mpl-hero-pools.csv | 658 | - |
| mpl-hero-stats.csv | 133 | - |
| mpl-hero-synergy.csv | 1698 | - |
| mpl-match-details.csv | 80 | - |
| mpl-mvp.csv | 8 | - |
| mpl-player-hero-stats.csv | 660 | - |
| mpl-player-pools.csv | 658 | - |
| mpl-player-stats.csv | 66 | - |
| mpl-players.csv | 91 | `role`=4, `nationality`=91, `profile_url`=91 |
| mpl-rosters.csv | 84 | `valid_from`=84, `valid_until`=84 |
| mpl-schedule.csv | 80 | - |
| mpl-seasons.csv | 1 | - |
| mpl-standings.csv | 9 | - |
| mpl-team-form.csv | 80 | - |
| mpl-team-stats.csv | 9 | - |
| mpl-teams.csv | 9 | - |

## Known gaps in the public source

- Per-game bans are not published on match detail pages. Only season-level ban totals exist (`mpl-hero-stats.csv`).
- Player nationality, profile URLs and contract dates are not published; those columns stay empty.
- Player statistics are season aggregates; per-game values exist only in `mpl-game-players.csv`.
- Only the current season is served. The site has no season selector or archive route.
- Playoff standings are published as an image only; the URL is kept in `mpl-seasons.csv`.
- `matches_played` and `win_rate` in `mpl-standings.csv` are derived from the official W-L record.
