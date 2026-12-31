"""Project-wide constants shared by the data pipeline and bundle exporter."""

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_RAW = ROOT / "data" / "raw"
DATA_PROCESSED = ROOT / "data" / "processed"
WEB_DATA = ROOT / "web" / "data"

# Direct Moonton game-services content source (no Rone Arena middleman).
MOONTON_BASE_URL = "https://api.gms.moontontech.com/api"
MOONTON_MIN_REQUEST_INTERVAL = 1.5

# Legacy Rone Arena hosts are only used for the MPL esports proxy for now.
BASE_URLS = ("https://arena.rone.dev/api", "https://arena.fastapicloud.dev/api")
RANK = "mythic"
DAYS = 7
RANK_TIERS = ("epic", "legend", "mythic", "honor", "glory")
RANK_TIER_LABELS = {
    "epic": "Epic",
    "legend": "Legend",
    "mythic": "Mythic",
    "honor": "Honor",
    "glory": "Glory",
}
DEFAULT_RANK_TIER = "mythic"

# Canonical lane order doubles as the tie-break / completion order.
LANES = ("roam", "jungle", "mid", "gold", "exp")
LANE_LABELS = {
    "roam": "Roam",
    "jungle": "Jungle",
    "mid": "Mid",
    "gold": "Gold",
    "exp": "Exp",
}
ROLES = ("tank", "fighter", "assassin", "mage", "marksman", "support")
OTHER_FEATURES = (
    "meta",
    "ally_synergy",
    "counter_edge",
    "frontline",
    "hard_cc",
    "early_wr",
    "late_wr",
)
LEAGUES = ("id", "ph", "my")

# Pro match details sometimes use an older or alternate hero name. Keys are normalized
# (lowercase alphanumeric only) and values are the canonical normalized hero name.
HERO_NAME_ALIASES = {
    "wuzetian": "zetian",
    # Common Liquipedia tournament abbreviations used in older/compact wikitext.
    "arlot": "arlott",
    "bea": "beatrix",
    "gs": "gusion",
    "kag": "kagura",
    "khuf": "khufra",
    "melis": "melissa",
    "sele": "selena",
    "sil": "silvanna",
    "teriz": "terizla",
    "xb": "xborg",
    "nata": "natalia",
    "bene": "benedetta",
    "ceci": "cecilion",
    "cecil": "cecilion",
    "dyr": "dyrroth",
    "esme": "esmeralda",
    "fara": "faramis",
    "fred": "fredrinn",
    "gatot": "gatotkaca",
    "guin": "guinevere",
    "haya": "hayabusa",
    "hel": "helcurt",
    "iri": "irithel",
    "jaw": "jawhead",
    "jh": "jawhead",
    "khu": "khufra",
    "lance": "lancelot",
    "lapu": "lapulapu",
    "leo": "leomord",
    "loli": "lolita",
    "luo": "luoyi",
    "mat": "mathilda",
    "mathil": "mathilda",
    "mino": "minotaur",
    "minsi": "minsitthar",
    "nova": "novaria",
    "obsi": "obsidia",
    "paq": "paquito",
    "paqu": "paquito",
    "popol": "popolandkupa",
    "terizia": "terizla",
    "bal": "balmond",
    "matilda": "mathilda",
    "paqui": "paquito",
    "phove": "phoveus",
    "rafa": "rafaela",
    "rora": "aurora",
    "teri": "terizla",
    "tig": "tigreal",
    "valen": "valentina",
    "wan": "wanwan",
    "yi": "yisunshin",
    "yss": "yisunshin",
    "yu": "yuzhong",
    "yz": "yuzhong",
}

# Hero-detail skill descriptions are matched case-insensitively after HTML tags
# are stripped. A skill counts as hard CC only when Moonton tags it "CC" and one
# of these patterns matches. Patterns include negation guards where descriptions
# mention a CC type without applying it (e.g. "interrupted by Suppression").
HARD_CC_PATTERNS = {
    "stun": r"\bstun(?:s|ned|ning)?\b",
    "airborne": (
        r"\bairborne\b|\bknock(?:s|ed|ing)?\s+(?:\w+\s+){0,2}(?:up|into the air)\b"
        r"|\bknocked into the air\b|\bfling(?:s|ing)?\s+(?:\w+\s+){0,2}(?:up|into the air)\b"
    ),
    "knockback": r"\bknock(?:s|ing|ed)?\s+(?:\w+\s+){0,2}back\b|\bknockback\b",
    "pull": r"\b(?:pull|pulls|pulled|pulling|drag|drags|dragged|dragging)\b",
    "taunt": r"\btaunt(?:s|ed|ing)?\b",
    "fear": r"\bfear(?:s|ed|ing)?\b",
    "charm": r"\bcharm(?:s|ed|ing)?\b",
    "petrify": r"\bpetrif(?:y|ies|ied|ying|ication)\b",
    "freeze": r"\bfreez(?:e|es|ing|ed)\b",
    "immobilize": r"\bimmobiliz(?:e|es|ed|ing|ation)\b|\bimmobilis(?:e|es|ed|ing)\b|\broot(?:s|ed|ing)?\b",
    "suppress": r"(?<!interrupted by )\bsuppress(?:es|ed|ing|ion)?\b",
    "sleep": r"\bsleep(?:s|ing)?\b|\bput(?:s|ting)?\s+(?:\w+\s+)?to sleep\b",
}

META_PICK_SHRINK = 0.002
LANE_FIT_CLAMP = 0.03
K_REPLIES = 12
MAX_BANS = 5

ELO_K = 32.0
ELO_INITIAL = 1500.0
# Recency decay half-lives (days) tuned in CV. Uniform weighting across 3 years
# (2024-2026) over-weights stale patches on forward chronological holdout.
RECENCY_HALF_LIFE_GRID = (365.0, 180.0)
RANKED_LENS_WEIGHTS = {
    "meta": 0.60,
    "ally_synergy": 1.80,
    "counter_edge": 2.20,
    "frontline": 0.06,
    "hard_cc": 0.04,
    "early_wr": 0.0,
    "late_wr": 0.0,
}
# 502 real ranked games (`npm run check:ranked`) swing 2.2 times as much as the weights above say,
# probably between 1.5 and 3.3. This is the careful end. It makes chances stronger, not reordered.
RANKED_CHANCE_STRETCH = 1.5

SOURCE_NAME = "Moonton public game services (https://api.gms.moontontech.com)"
ATTRIBUTION = (
    "Game data from Moonton's public game services (api.gms.moontontech.com). Game data © Moonton. "
    "Pro match details from official MPL league sites via Rone Arena."
)
NON_AFFILIATION = "Not affiliated with Moonton."

# Vendored Liquipedia-derived pro draft dataset (see data/external/SOURCES.md).
EXTERNAL_DIR = ROOT / "data" / "external"
LIQUIPEDIA_CSV_URL = (
    "https://raw.githubusercontent.com/RynLarps/mlbb-draft-predictor/main/data/drafts.csv"
)
LIQUIPEDIA_CSV = EXTERNAL_DIR / "liquipedia_mpl_drafts.csv"
CSV_RETRIEVED_AT = "2026-12-15"
PRO_DATA_LICENSE = "CC BY-SA 3.0"
PRO_DATA_ATTRIBUTION = (
    "Pro draft data from Liquipedia Mobile Legends (https://liquipedia.net/mobilelegends), "
    "CC BY-SA 3.0."
)
PRO_DATA_MIRROR_CREDIT = "CSV mirror: RynLarps/mlbb-draft-predictor (GitHub)."
# Own Liquipedia wikitext scrape (pipeline.liquipedia_scrape); its 2024-2026 S-tier and
# A-tier CSVs supplement the Pro lens training set (deduplicated S-before-A).
PRO_SUPPLEMENT_CSV = EXTERNAL_DIR / "liquipedia_s_tier_2025_2026_games.csv"
PRO_MIN_DATE = "2024-01-01"
PRO_INTEL_MIN_DATE = "2025-01-01"
PRO_SA_SUPPLEMENT_CSVS = (
    ("S", EXTERNAL_DIR / "liquipedia_s_tier_2025_2026_games.csv"),
    ("S", EXTERNAL_DIR / "liquipedia_s_tier_remaining_games.csv"),
    ("A", EXTERNAL_DIR / "liquipedia_a_tier_2025_2026_games.csv"),
    ("A", EXTERNAL_DIR / "liquipedia_a_tier_leagues_games.csv"),
    ("A", EXTERNAL_DIR / "liquipedia_a_tier_older_games.csv"),
    ("A", EXTERNAL_DIR / "liquipedia_a_tier_regional_games.csv"),
    ("A", EXTERNAL_DIR / "liquipedia_a_tier_remaining_games.csv"),
)

# Additional external datasets (see data/external/SOURCES.md and source_files.json).
HISTORICAL_DIR = EXTERNAL_DIR / "liquipedia_historical"
HISTORICAL_GAMES_CSV = HISTORICAL_DIR / "consolidated_game_data_20240505.csv"
HISTORICAL_TOURNAMENTS_CSV = HISTORICAL_DIR / "tournament_data.csv"
HISTORICAL_HERO_INFO_CSV = HISTORICAL_DIR / "hero_info.csv"
HISTORICAL_SOURCE = "liquipedia-historical-20240505"
HISTORICAL_RETRIEVED_AT = "2026-12-15"
MPL_ID_S18_DIR = EXTERNAL_DIR / "mpl_id_s18"
MPL_ID_S18_DRAFTS_CSV = MPL_ID_S18_DIR / "mpl-drafts.csv"
MPL_ID_S18_ATTRIBUTION = (
    "MPL Indonesia S18 lane splits from id-mpl.com via MPLAnalisis (CC BY 4.0)."
)
MLBB_API_DIR = EXTERNAL_DIR / "mlbb_api"
WEEKLY_META_DIR = EXTERNAL_DIR / "rone_weekly_meta"
PRO_ITEMS_ARCHIVE = EXTERNAL_DIR / "rone_pro_items.json"
PATCH_NOTES = EXTERNAL_DIR / "patch_notes.json"

CV_FOLDS = 5
TRAIN_SEED = 17
A_TIER_WEIGHT_GRID = (0.5, 1.0)
TIER1_OOF_MIN_GAMES = 500
TIER1_CHRONO_MIN_SERIES = 20
FULL_GAMMA_GRID = (0.0, 0.25, 0.5, 1.0)
FULL_L2_HERO_GRID = (0.3, 1.0, 3.0, 10.0)
FULL_L2_OTHER_GRID = (1.0, 3.0, 10.0, 30.0)
HERO_ONLY_GAMMA_GRID = (0.0, 0.25, 0.5, 1.0)
HERO_ONLY_L2_HERO_GRID = (0.3, 1.0, 3.0, 10.0)
PARSIMONY_TOL = 0.0005
FIXED_HERO_ONLY_GAMMA = 0.0
FIXED_HERO_ONLY_L2_HERO = 3.0
DATA_SOURCE = "liquipedia-pro-sa-2024-2026"

MIN_REQUEST_INTERVAL = 0.25
