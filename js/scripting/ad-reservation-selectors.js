// Structural ad containers used by automatic cleanup and manual banner hides.
// Matching a container alone does not authorize a manual hide.
self.talonAdReservationSelector = [
    '[data-ad-unit]',
    '[data-ad-slot]',
    '.ad-slot',
    '.ad-slot-rail__container',
    '.container--ads',
    '.ads',
    '.ads__slot',
    '[class*="leaderboard" i]',
    '[class*="container--ads" i]',
].join(',');
