# What stands out: design

**Status:** approved in conversation on 2026-12-30. Small change, so this is the short form.

## Intent

The app collects rates for five ranks and a snapshot every night, but shows one day's rates and one weekly change. Turn that into decisions: who to ban, pick and practise. Not charts to browse.

## What it shows

A **What stands out** section at the top of **Meta & pool**, for the chosen rank, following the lane and role filters. Up to four heroes a group, each with the reason and its numbers.

| Group | Rule |
| --- | --- |
| Bans you may not need | Banned in 15% of games or more, wins 49% or less |
| Strong and usually open | Wins 52% or more, banned in 5% or less |
| Rising / Falling | At least three weekly points, every step the same way by 0.3 points or more, 2 points or more in all |
| Better or worse at this rank | 3 points or more from the hero's average in the other four ranks |
| Your pool | Pool heroes that are rising, falling, just changed by a patch, or moved 1.5 points in a week; and up to three heroes worth learning in the lanes of your main heroes |

Rules on win rate need a pick share of 0.3%. Below that, one day differs from the week by up to 2.6 points in Glory. Rone does not publish game counts, so pick share stands in for them.

Tapping a hero closes the dialog and opens its detail, with a win-rate line by week.

## Limits

- The win chance and the suggestions do not change.
- A rare hero with a high win rate is often played by specialists. The section says so.
- A low win rate does not prove that a ban is wasted, so the heading says "may".

## Data

`load_rank_meta` adds `rankMeta.trendDates` and `hero.trend[tier]`: up to six win rates in percent, oldest first, a week or more apart so their 7-day windows do not overlap. It accepts six days when nothing older fits, as between 15 and 21 December. The last point is the rate the table shows. This adds about 20 KB to the app data.

## Approaches

1. **Rules in the browser on a small exported series (chosen).** Follows the rank, the filters and the pool, which never leaves the browser.
2. **Compute the groups in the pipeline.** Smaller browser code, but it cannot know the pool or the filters.
3. **Export every daily point.** Daily points share six of their seven days, so they look smoother than they are and add about 75 KB.
