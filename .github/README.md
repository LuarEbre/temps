# temps

[![Netlify Status](https://api.netlify.com/api/v1/badges/3ae7aae7-f874-4c72-a387-729a31ffe2de/deploy-status)](https://app.netlify.com/projects/temps-game/deploys)
![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=flat&logo=javascript&logoColor=black)
![Node.js](https://img.shields.io/badge/Node.js-339933?style=flat&logo=node.js&logoColor=white)
![HTML5](https://img.shields.io/badge/HTML5-E34F26?style=flat&logo=html5&logoColor=white)
![CSS3](https://img.shields.io/badge/CSS3-1572B6?style=flat&logo=css&logoColor=white)

<br>
<br>

<p align="center">
  <img src="/src/Images/Logo/temps_light.png#gh-light-mode-only" width="550" alt="Temps Logo Light"/>
  <img src="/src/Images/Logo/temps.png#gh-dark-mode-only" width="550" alt="Temps Logo Dark"/>
</p>

> **temps** > */ tɑ̃ /* • *noun, fr.*
> 1. weather.
> 2. short for *temperatures*.

### A global game of higher or lower, driven by the live, unpredictable weather of Earth.

Because weather data is fetched in real-time, no two runs are ever the same. <br> The time of day, local elevation, season, and the rotation of the Earth all actively rewrite the rules while you play.

### **[Play temps!](https://temps-game.netlify.app)**

## How to Play

1. Choose **Daily Mode** (same seeded sequence worldwide each UTC day) or **Freeplay** (optionally locked to a custom 10-character seed).
2. You are presented with 2 locations — guess whether the right location's live temperature is **HIGHER ↑** or **LOWER ↓** than the left.
3. Use your geography knowledge, the live local time, and elevation as clues.
4. Keep your streak alive as the winning location shifts left to become your next baseline — if you miss, you must try again.

### Controls
* **Guess Higher / Lower:** `↑` / `W` and `↓` / `S`
* **Play Again (Game Over):** `Enter` or `Space`
* **Toggle Temperature Units (`°C` / `°F`):** `U`
* **Toggle Elevation Units (`m` / `ft`):** `Shift + U` or `E`

## Features

**Real-Time Weather & Elevation:**
* Live temperatures, UTC timezone offsets, and ground elevation are fetched and cached per coordinate, keeping every matchup grounded in current Earth conditions.

**Global Scope (8,342 Locations Across 254 Territories):**
* Curated dataset covering **254 sovereign nations, overseas territories, and remote stations** (from Antarctica and Svalbard to Tokelau, Cocos Islands, and Tristan da Cunha) with equal `1.0` territory draw weighting and original-aspect-ratio waving SVG flags.

**Daily Mode, Custom Seeds & Session Resume:**
* **Daily Mode** resets at `00:00 UTC` with its own daily score & highscore; **Freeplay** supports shareable seed URLs, custom seeds, and returning to the menu to **Continue** an active run.

**Badge Drawer (16 Collectible Badges):**
* Track persistent milestones such as **Hot Streaks**, **Close Calls** (`≤ 0.5°C` / `0.9°F`), **World Explorer** (with an interactive **Missing countries** checklist on *Mr. Worldwide*)

**Instant Zero-Friction Gameplay & Privacy:**
* A deterministic 10-round background prefetch queue and batched API endpoints (`/.netlify/functions/openWeather`, `/.netlify/functions/pexels`) eliminate wait time between rounds.
* Strictly **cookie-free**: unit preferences, highscores, daily lock state, and badge progress live purely in `localStorage`.

## Built With
**Frontend:**
* Vanilla JavaScript (ES Modules), HTML5, CSS3

**Backend & Edge:**
* Node.js (Netlify Functions) & Netlify Edge Functions

**Data & APIs:**
* [SimpleMaps](https://simplemaps.com/data/world-cities) – base city dataset
* [Pexels](https://www.pexels.com/api/) – dynamic background photos by city & territory
* [OpenWeather](https://openweathermap.org/api) – live temperature & timezone data
* [Open-Meteo](https://open-meteo.com/) – elevation lookup
