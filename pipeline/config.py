"""Project-wide constants shared by the data pipeline and bundle exporter."""

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_RAW = ROOT / "data" / "raw"
DATA_PROCESSED = ROOT / "data" / "processed"
WEB_DATA = ROOT / "web" / "data"

BASE_URLS = ("https://arena.rone.dev/api", "https://arena.fastapicloud.dev/api")
RANK = "mythic"
DAYS = 7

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
    "tank",
    "fighter",
    "assassin",
    "mage",
    "marksman",
    "support",
)
LEAGUES = ("id", "ph", "my")

# Pro match details sometimes use an older or alternate hero name. Keys are normalized
# (lowercase alphanumeric only) and values are the canonical normalized hero name.
HERO_NAME_ALIASES = {
    "wuzetian": "zetian",
}

META_PICK_SHRINK = 0.02
LANE_FIT_CLAMP = 0.03
K_REPLIES = 12
MAX_BANS = 5

SOURCE_NAME = "Rone Arena API (https://arena.rone.dev)"
ATTRIBUTION = "Data from Rone Arena API (https://arena.rone.dev). Game data © Moonton."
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

CV_FOLDS = 5
TRAIN_SEED = 17
GAMMA_GRID = (0.5, 1.0, 2.0)
L2_HERO_GRID = (1.0, 3.0, 10.0)
L2_OTHER_GRID = (3.0, 10.0, 30.0)

MIN_REQUEST_INTERVAL = 0.25
