(function () {
    const price = document.getElementById('paid-assessment-price');
    const inclusion = document.getElementById('paid-assessment-inclusion');
    if (!price && !inclusion) return;
    fetch('/api/pricing/paid', { cache: 'no-store', credentials: 'omit', headers: { Accept: 'application/json' } })
        .then(response => response.ok ? response.json() : {})
        .then(data => {
            if (price && typeof data?.price === 'string') price.textContent = data.price;
            if (inclusion && typeof data?.inclusion === 'string' && data.inclusion) {
                inclusion.textContent = data.inclusion;
                inclusion.hidden = false;
            }
        })
        .catch(() => { /* The default copy remains visible when pricing is unavailable. */ });
}());
