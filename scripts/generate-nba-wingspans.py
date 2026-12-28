"""Refresh lib/nba-wingspans.json from the NBA.com combine CSV on stdin.

Source: https://github.com/ismayc/nba-season-data/blob/b5b96b7dd49c9ffce1fee5ab23b7337de4ae612b/data/combine/anthro.csv
Via hoopR.nba.stats authors (https://github.com/sportsdataverse/hoopR-nba-stats-data),
CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Keep the latest measured
wingspan per NBA ID and convert inches to feet and inches without rounding.
"""

import csv
import sys
from decimal import Decimal
from pathlib import Path

rows = sorted(csv.DictReader(sys.stdin), key=lambda row: int(row['combine_year']))
wingspans = {}
for row in rows:
    player_id = int(row['player_id'])
    # The combine uses -1 for multiple unrelated players without an NBA ID.
    if player_id <= 0 or not row['wingspan']:
        continue
    span = Decimal(row['wingspan'])
    if not span.is_finite() or span <= 0:
        raise ValueError(f'Invalid wingspan for NBA ID {player_id}')
    feet, inches = divmod(span, 12)
    wingspans[player_id] = f'{feet}′{inches.normalize():f}″'

if not wingspans:
    raise ValueError('No combine measurements found')
entries = [f'"{key}": "{wingspans[key]}"' for key in sorted(wingspans)]
lines = [', '.join(entries[i:i + 5]) for i in range(0, len(entries), 5)]
target = Path(__file__).resolve().parents[1] / 'lib/nba-wingspans.json'
target.write_text('{\n  ' + ',\n  '.join(lines) + '\n}\n', encoding='utf-8')
