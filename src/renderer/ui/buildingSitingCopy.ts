/** Player guidance corresponding to terrainOutput; not used to validate a site. */
export function requiredSitingHint(buildingId: string): string | undefined {
  switch (buildingId) {
    case 'bld_tin_mine': return '选址要求：占地含丘陵，\n或距有存量的石脉不超过2格。';
    case 'bld_water_mill': return '选址要求：占地须与河道共用一条边。';
    default: return undefined;
  }
}
