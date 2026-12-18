"""Cartelle del progetto, calcolate una volta sola: i moduli stanno in sottopacchetti e non devono contare i livelli da sé."""
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
ROOT = BACKEND_DIR.parent
STATIC_DIR = BACKEND_DIR / 'static'
