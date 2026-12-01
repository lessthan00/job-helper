'use strict';

const provinces = require('../data/provinces.json');

const ALIASES = new Map();
for (const name of Object.keys(provinces)) {
  ALIASES.set(name, name);
  ALIASES.set(name.replace(/(省|市|自治区|特别行政区)$/, ''), name);
}
// 常见简称
ALIASES.set('内蒙古', '内蒙古自治区');
ALIASES.set('广西', '广西壮族自治区');
ALIASES.set('宁夏', '宁夏回族自治区');
ALIASES.set('新疆', '新疆维吾尔自治区');
ALIASES.set('西藏', '西藏自治区');
ALIASES.set('香港', '香港特别行政区');
ALIASES.set('澳门', '澳门特别行政区');

function listProvinces() {
  return Object.entries(provinces).map(([name, info]) => ({
    name,
    code: info.code,
    cityCount: info.cities.length,
    cities: info.cities,
  }));
}

function resolveProvince(input) {
  const value = String(input || '').trim();
  if (!value) return null;
  return ALIASES.get(value) || null;
}

function citiesOfProvince(input) {
  const name = resolveProvince(input);
  if (!name) return [];
  return [...provinces[name].cities];
}

function provinceOfCity(city) {
  for (const [name, info] of Object.entries(provinces)) {
    if (info.cities.includes(city)) return name;
  }
  return null;
}

module.exports = { listProvinces, resolveProvince, citiesOfProvince, provinceOfCity };
