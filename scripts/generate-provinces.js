#!/usr/bin/env node
'use strict';

/**
 * 生成 data/provinces.json：省份 → BOSS 城市名列表。
 * 数据源：china-division（devDependency，仅在生成时使用）。
 * BOSS 城市名通常省略“市”，自治州保留全称；这里做后缀/前缀匹配。
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const boss = JSON.parse(fs.readFileSync(path.join(root, 'data', 'city_codes.json'), 'utf8'));
const pc = require('china-division/dist/pc-code.json');

const MUNICIPALITIES = new Set(['北京市', '上海市', '天津市', '重庆市']);

function stripSuffix(name) {
  return name
    .replace(/(市辖区|省直辖县级行政区划|自治区直辖县级行政区划)$/, '')
    .replace(/(特别行政区|自治州|地区|盟|市)$/, '');
}

function buildIndex() {
  const byNormalized = new Map();
  for (const name of Object.keys(boss)) {
    const normalized = stripSuffix(name);
    if (!byNormalized.has(normalized)) byNormalized.set(normalized, []);
    byNormalized.get(normalized).push(name);
  }
  return byNormalized;
}

function matchCity(dataName, index) {
  const normalized = stripSuffix(dataName);
  if (index.has(normalized)) return index.get(normalized)[0];
  for (const [key, names] of index) {
    if (!key) continue;
    if (normalized.startsWith(key) || key.startsWith(normalized)) return names[0];
  }
  return null;
}

const index = buildIndex();
const provinces = {};
const unmatched = [];
let matchedCount = 0;

for (const province of pc) {
  if (!province.name || province.code.startsWith('71') || province.code.startsWith('81') || province.code.startsWith('82')) {
    continue;
  }
  const provinceName = province.name;
  const cities = [];

  if (MUNICIPALITIES.has(provinceName)) {
    const bossName = provinceName.replace(/市$/, '');
    if (boss[bossName]) {
      cities.push(bossName);
      matchedCount += 1;
    }
  } else {
    for (const city of province.children || []) {
      const bossName = matchCity(city.name, index);
      if (bossName) {
        if (!cities.includes(bossName)) cities.push(bossName);
        matchedCount += 1;
      } else {
        unmatched.push(`${provinceName}/${city.name}`);
      }
    }
  }

  if (cities.length) {
    provinces[provinceName] = { code: province.code, cities };
  }
}

for (const name of ['香港', '澳门', '台湾']) {
  if (boss[name]) {
    const key = name === '香港' ? '香港特别行政区' : name === '澳门' ? '澳门特别行政区' : '台湾省';
    provinces[key] = { code: name, cities: [name] };
    matchedCount += 1;
  }
}

const out = path.join(root, 'data', 'provinces.json');
fs.writeFileSync(out, JSON.stringify(provinces, null, 2) + '\n', 'utf8');

console.log(`provinces: ${Object.keys(provinces).length}, cities matched: ${matchedCount}`);
console.log(`unmatched: ${unmatched.length}`);
console.log(unmatched.slice(0, 20).join(', '));
console.log(`written: ${out}`);
