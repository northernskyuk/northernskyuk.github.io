(() => {
    const cabinet = document.querySelector('.jubeat-cabinet');
    const width = cabinet.offsetWidth;
    const height = cabinet.offsetHeight;

    function fitCabinet() {
        const scale = Math.min(1, window.innerWidth / width, window.innerHeight / height);
        cabinet.style.zoom = scale;
    }

    fitCabinet();
    window.addEventListener('resize', fitCabinet);
})();

const gridRevealTimers = new WeakMap();

function revealCabinetGrid(grid) {
    clearTimeout(gridRevealTimers.get(grid));
    grid.classList.remove('grid-reveal');
    void grid.offsetWidth;
    grid.classList.add('grid-reveal');
    gridRevealTimers.set(grid, setTimeout(() => grid.classList.remove('grid-reveal'), 260));
}
