/**
 * Creates a deterministic lookahead queue that preserves the exact seeded PRNG
 * draw order while keeping active + upcoming rounds hydrated ahead of user input.
 */
export function createPrefetchQueue({
    drawCity,
    fetchWeather,
    fetchImage,
    onSlotUpdated,
    lookaheadCount = 10,
    imageLookaheadCount = lookaheadCount,
    maxBackgroundConcurrency = 6
}) {
    const targetLength = 2 + lookaheadCount;
    const imageTargetLength = Math.min(targetLength, 2 + Math.max(0, imageLookaheadCount));
    let queue = [];
    let generationId = 0;
    let nextSlotId = 1;
    let activeBackgroundCount = 0;

    function makeSlot(city) {
        return {
            id: nextSlotId++,
            city,
            weather: null,
            images: null,
            weatherDone: false,
            imageDone: false,
            weatherStarted: false,
            imageStarted: false
        };
    }

    function hydrateSlot(slot, priority, genId, isBackground, includeImage = true) {
        if (genId !== generationId) return;
        const needWeather = !slot.weatherStarted;
        const needImage = includeImage && !slot.imageStarted;
        if (!needWeather && !needImage) return;

        if (needWeather) slot.weatherStarted = true;
        if (needImage) slot.imageStarted = true;

        if (isBackground) {
            activeBackgroundCount++;
        }

        const pending = [];

        if (needWeather) {
            pending.push(
                Promise.resolve()
                    .then(() => fetchWeather(slot.city))
                    .then((weather) => {
                        if (genId !== generationId) return;
                        slot.weather = weather;
                        slot.weatherDone = true;
                        onSlotUpdated?.(slot, "weather");
                    })
                    .catch(() => {
                        if (genId !== generationId) return;
                        slot.weatherDone = true;
                        onSlotUpdated?.(slot, "weather");
                    })
            );
        }

        if (needImage) {
            pending.push(
                Promise.resolve()
                    .then(() => fetchImage(slot.city, { priority }))
                    .then((images) => {
                        if (genId !== generationId) return;
                        slot.images = images;
                        slot.imageDone = true;
                        onSlotUpdated?.(slot, "images");
                    })
                    .catch(() => {
                        if (genId !== generationId) return;
                        slot.imageDone = true;
                        onSlotUpdated?.(slot, "images");
                    })
            );
        }

        if (isBackground) {
            Promise.all(pending).finally(() => {
                activeBackgroundCount = Math.max(0, activeBackgroundCount - 1);
                if (genId === generationId) {
                    pumpBackgroundHydration();
                }
            });
        }
    }

    function pumpBackgroundHydration() {
        const genId = generationId;
        for (let i = 2; i < queue.length; i++) {
            if (activeBackgroundCount >= maxBackgroundConcurrency) break;
            const slot = queue[i];
            const includeImage = i < imageTargetLength;
            const needsWork = !slot.weatherStarted || (includeImage && !slot.imageStarted);
            if (needsWork) {
                hydrateSlot(slot, "auto", genId, true, includeImage);
            }
        }
    }

    function appendNextSlot() {
        let candidate = drawCity();
        if (queue.length >= 2) {
            const prev2 = queue[queue.length - 2].city;
            const prev1 = queue[queue.length - 1].city;
            while (candidate === prev2 || candidate === prev1) {
                candidate = drawCity();
            }
        } else if (queue.length === 1) {
            const prev1 = queue[0].city;
            while (candidate === prev1) {
                candidate = drawCity();
            }
        }
        queue.push(makeSlot(candidate));
    }

    function reset() {
        generationId++;
        activeBackgroundCount = 0;
        queue = [];
    }

    function init(startStep = 0) {
        reset();
        const genId = generationId;
        const safeStep = Number.isInteger(startStep) && startStep > 0 ? startStep : 0;

        const city0 = drawCity();
        let city1 = drawCity();
        while (city0 === city1) {
            city1 = drawCity();
        }
        let city2 = drawCity();
        while (city1 === city2) {
            city2 = drawCity();
        }

        queue.push(makeSlot(city0), makeSlot(city1), makeSlot(city2));
        for (let step = 0; step < safeStep; step++) {
            while (queue.length < 3) {
                appendNextSlot();
            }
            queue.shift();
            appendNextSlot();
        }
        while (queue.length < targetLength) {
            appendNextSlot();
        }

        hydrateSlot(queue[0], "high", genId, false);
        hydrateSlot(queue[1], "high", genId, false);
        pumpBackgroundHydration();

        return [queue[0], queue[1]];
    }

    function shift() {
        if (queue.length === 0) {
            return init();
        }

        queue.shift();
        while (queue.length < targetLength) {
            appendNextSlot();
        }

        const genId = generationId;
        if (queue[0] && (!queue[0].weatherStarted || !queue[0].imageStarted)) {
            hydrateSlot(queue[0], "high", genId, false, true);
        }
        if (queue[1] && (!queue[1].weatherStarted || !queue[1].imageStarted)) {
            hydrateSlot(queue[1], "high", genId, false, true);
        }
        pumpBackgroundHydration();

        return [queue[0], queue[1]];
    }

    function getActivePair() {
        return [queue[0] || null, queue[1] || null];
    }

    function getQueue() {
        return queue.slice();
    }

    return {
        init,
        shift,
        reset,
        getActivePair,
        getQueue
    };
}
