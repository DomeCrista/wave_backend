# ADR-0116 — Client Gemini con l'SDK ufficiale `google-genai`

Data: 2026-11-13. Stato: accettato (richiesta dell'utente). Sostituisce la parte "solo libreria standard" di [ADR-0107](0107-gemini-driving-assistant.md); il resto di quell'ADR (budget, catena, digest pubblici) resta valido.

## Contesto

Il client dell'assistente parlava con la REST API di Gemini a mano (`urllib`). L'utente vuole usare l'SDK ufficiale `google-genai`, che segue le novità dell'API (nuovi modelli, livelli di thinking, schemi) senza che il backend riscriva JSON e classificazione degli errori.

## Decisione

- `backend/gemini.py`: `GeminiClient` usa `google.genai.Client`; l'SDK è importato **al primo uso**, quindi senza `WAVECAR_GEMINI_API_KEY` non viene mai caricato. Interfaccia invariata: `generate(...)` restituisce il JSON e solleva `GeminiError` con gli stessi `kind` (retry, timeout, quota, minute, gone, auth, thinking, invalid); budget, catena e `ai_insights.py` non cambiano.
- **API `v1beta`** fissata in `API_VERSION`: l'SDK usa `v1` di default, dove i modelli nuovi e `thinkingLevel` non sono serviti.
- **Un solo tentativo** (`HttpRetryOptions(attempts=1)`) e timeout di 40 s: ritentare e passare al modello successivo lo decide il backend contro il budget giornaliero, non l'SDK.
- Dipendenza aggiunta a `backend/requirements.txt` con versione fissa (`google-genai==3.3.0`); porta con sé `httpx2`, `requests`, `google-auth`, `pydantic`, `websockets`, `tenacity`, `anyio`: l'immagine Docker cresce.
- La chiave resta solo in `runtime/backend.env` e viene ancora tolta da ogni errore e log.

## Conseguenze

Nessun cambio di variabili d'ambiente né di API del backend. I test usano un finto SDK con i tipi reali dell'SDK (`test_gemini.py`: `FakeSdk`, `api_error`). **[V]** Non è stata fatta una chiamata reale a Gemini con il client nuovo: verificato solo contro un server locale (corpo, intestazione della chiave, 429/503/timeout); alla prima chiamata vera controllare `/api/insights/ai/status` e i log.
