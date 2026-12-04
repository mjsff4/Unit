#!/usr/bin/env python3
"""
Named places from OpenStreetMap for the TCFD / Wallace mutual-aid area, as Resgrid POI import files.

Area: a box around Wallace, Terra Cotta, Ottawa, Naplate, Marseilles, Peru, LaSalle, Oglesby, Utica,
Grand Ridge, Serena and Sheridan (LaSalle County, IL). Each place is sorted into a Resgrid POI type;
Resgrid imports one POI type per file, so there is one CSV per type (Name, Latitude, Longitude,
Address, City, State, Zip, Notes), plus a review spreadsheet of everything.

Data (c) OpenStreetMap contributors, ODbL. Standard library only; one Overpass query.

Usage: python osm_places.py OUT_DIR
"""
import csv
import json
import math
import os
import re
import sys
import time
import urllib.parse
import urllib.request

SOUTH, WEST, NORTH, EAST = 41.18, -89.20, 41.60, -88.60

TOWNS = {
    'Ottawa': (41.3456, -88.8426),
    'Naplate': (41.3311, -88.8798),
    'Marseilles': (41.3309, -88.7082),
    'Peru': (41.3275, -89.1290),
    'LaSalle': (41.3334, -89.0918),
    'Oglesby': (41.2953, -89.0593),
    'Utica': (41.3434, -89.0098),
    'Grand Ridge': (41.2367, -88.8323),
    'Serena': (41.4917, -88.7320),
    'Sheridan': (41.5300, -88.6798),
}

ENDPOINTS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
]

QUERY = f"""
[out:json][timeout:240][bbox:{SOUTH},{WEST},{NORTH},{EAST}];
(
  nwr["name"]["amenity"];
  nwr["name"]["shop"];
  nwr["name"]["office"];
  nwr["name"]["craft"];
  nwr["name"]["healthcare"];
  nwr["name"]["emergency"="ambulance_station"];
  nwr["name"]["social_facility"];
  nwr["name"]["tourism"];
  nwr["name"]["leisure"];
  nwr["name"]["man_made"~"^(works|wastewater_plant|water_works|water_tower|silo|storage_tank|bridge|lighthouse|pier)$"];
  nwr["name"]["power"~"^(plant|substation)$"];
  nwr["name"]["industrial"];
  nwr["name"]["landuse"~"^(industrial|quarry|cemetery|commercial|retail)$"];
  nwr["name"]["aeroway"~"^(aerodrome|helipad|heliport)$"];
  nwr["name"]["railway"~"^(station|halt)$"];
  nwr["name"]["waterway"~"^(dam|weir|lock_gate|waterfall)$"];
  nwr["name"]["lock"="yes"];
  nwr["name"]["natural"~"^(valley|peak|cliff|cave_entrance|beach)$"];
  nwr["name"]["historic"~"^(building|castle|monument|fort|mine|manor|church|ruins|ship|locomotive)$"];
  nwr["name"]["building"~"^(commercial|retail|industrial|warehouse|office|hospital|school|church|civic|public|government|hotel|apartments|dormitory|college|university|fire_station|train_station|transportation)$"];
  nwr["name"]["highway"="rest_area"];
);
out center tags;
"""

MEDICAL_AMENITY = {'hospital', 'clinic', 'doctors', 'dentist', 'pharmacy', 'nursing_home'}
SCHOOL_AMENITY = {'school', 'college', 'university', 'kindergarten', 'childcare', 'music_school', 'language_school', 'driving_school'}
GOV_AMENITY = {'townhall', 'courthouse', 'police', 'fire_station', 'post_office', 'library', 'community_centre', 'prison', 'ranger_station', 'public_building', 'social_centre'}
REC_AMENITY = {'theatre', 'cinema', 'arts_centre', 'events_venue', 'casino', 'nightclub', 'planetarium', 'conference_centre', 'exhibition_centre'}
TRANSPORT_AMENITY = {'bus_station', 'ferry_terminal'}
BUSINESS_AMENITY = {
    'restaurant', 'fast_food', 'cafe', 'bar', 'pub', 'biergarten', 'ice_cream', 'food_court', 'bank', 'fuel', 'car_wash',
    'car_rental', 'veterinary', 'marketplace', 'internet_cafe', 'money_transfer', 'payment_centre', 'funeral_hall',
    'crematorium', 'animal_boarding', 'animal_shelter', 'vehicle_inspection', 'boat_rental', 'truck_rental', 'storage_rental',
}
CHURCH_AMENITY = {'place_of_worship', 'monastery'}
REC_LEISURE = {
    'park', 'nature_reserve', 'golf_course', 'sports_centre', 'stadium', 'marina', 'slipway', 'swimming_pool', 'water_park',
    'fitness_centre', 'ice_rink', 'bowling_alley', 'recreation_ground', 'dog_park', 'fishing', 'dance', 'miniature_golf',
    'horse_riding', 'resort', 'summer_camp', 'trampoline_park', 'amusement_arcade', 'escape_game', 'sports_hall', 'disc_golf_course',
}
LODGING_TOURISM = {'hotel', 'motel', 'guest_house', 'hostel', 'camp_site', 'caravan_site', 'chalet', 'apartment', 'cabin'}
REC_TOURISM = {'museum', 'attraction', 'theme_park', 'zoo', 'viewpoint', 'picnic_site', 'gallery', 'aquarium', 'winery'}
INDUSTRIAL_MAN_MADE = {'works', 'wastewater_plant', 'water_works', 'water_tower', 'silo', 'storage_tank'}
LANDMARK_MAN_MADE = {'bridge', 'lighthouse', 'pier'}

TYPES = [
    'Medical',
    'Schools & Childcare',
    'Government & Public Safety',
    'Churches',
    'Lodging & Camping',
    'Parks & Recreation',
    'Industrial & Utilities',
    'Transportation',
    'Landmarks & Waterways',
    'Apartments & Housing',
    'Businesses',
]


def classify(t):
    """The Resgrid POI type for a place's OSM tags, or None to leave it out."""
    amenity, shop, office, craft = t.get('amenity'), t.get('shop'), t.get('office'), t.get('craft')
    tourism, leisure, building = t.get('tourism'), t.get('leisure'), t.get('building')
    if amenity in MEDICAL_AMENITY or 'healthcare' in t or t.get('emergency') == 'ambulance_station' or amenity == 'social_facility' or 'social_facility' in t:
        return 'Medical'
    if building in ('hospital',):
        return 'Medical'
    if amenity in SCHOOL_AMENITY or building in ('school', 'college', 'university', 'dormitory'):
        return 'Schools & Childcare'
    if amenity in GOV_AMENITY or office == 'government' or building in ('civic', 'public', 'government', 'fire_station'):
        return 'Government & Public Safety'
    if amenity in CHURCH_AMENITY or building == 'church' or t.get('historic') == 'church':
        return 'Churches'
    if tourism in LODGING_TOURISM or building == 'hotel':
        return 'Lodging & Camping'
    if leisure in REC_LEISURE or tourism in REC_TOURISM or amenity in REC_AMENITY:
        return 'Parks & Recreation'
    if (t.get('man_made') in INDUSTRIAL_MAN_MADE or t.get('power') in ('plant', 'substation') or 'industrial' in t
            or t.get('landuse') in ('industrial', 'quarry') or building in ('industrial', 'warehouse')):
        return 'Industrial & Utilities'
    if (t.get('aeroway') in ('aerodrome', 'helipad', 'heliport') or t.get('railway') in ('station', 'halt') or amenity in TRANSPORT_AMENITY
            or t.get('highway') == 'rest_area' or building in ('train_station', 'transportation')):
        return 'Transportation'
    if (t.get('waterway') in ('dam', 'weir', 'lock_gate', 'waterfall') or t.get('lock') == 'yes'
            or t.get('natural') in ('valley', 'peak', 'cliff', 'cave_entrance', 'beach') or t.get('man_made') in LANDMARK_MAN_MADE
            or t.get('landuse') == 'cemetery' or amenity == 'grave_yard' or 'historic' in t):
        return 'Landmarks & Waterways'
    if building == 'apartments':
        return 'Apartments & Housing'
    if (shop and shop not in ('vacant', 'no')) or (office and office not in ('vacant', 'no')) or craft or amenity in BUSINESS_AMENITY:
        return 'Businesses'
    if building in ('commercial', 'retail', 'office') or t.get('landuse') in ('commercial', 'retail'):
        return 'Businesses'
    return None


def kind(t):
    """A short description of what the place is, from its main tag."""
    for key in ('amenity', 'healthcare', 'shop', 'office', 'craft', 'tourism', 'leisure', 'man_made', 'power', 'industrial', 'aeroway',
                'railway', 'waterway', 'natural', 'historic', 'landuse', 'emergency', 'social_facility', 'highway', 'building'):
        if key in t and t[key] not in ('yes',):
            return f'{key}={t[key]}'
    return ''


def nearest_town(lat, lon):
    best, best_km = None, None
    for name, (tlat, tlon) in TOWNS.items():
        km = distance_m(lat, lon, tlat, tlon) / 1000
        if best_km is None or km < best_km:
            best, best_km = name, km
    return best, best_km


def distance_m(lat1, lon1, lat2, lon2):
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def fetch():
    body = urllib.parse.urlencode({'data': QUERY}).encode()
    last = None
    for attempt in range(3):
        for url in ENDPOINTS:
            try:
                req = urllib.request.Request(url, data=body, headers={'User-Agent': 'TCFD-Resgrid-POI-pull/1.0 (one-off, github.com/Mjsff4)'})
                with urllib.request.urlopen(req, timeout=300) as resp:
                    data = json.load(resp)
                print(f'Overpass: {len(data.get("elements", []))} elements from {url}')
                return data
            except Exception as error:  # try the next mirror
                last = error
                print(f'Overpass {url} failed: {error}')
        time.sleep(30)
    raise SystemExit(f'All Overpass endpoints failed: {last}')


def norm(name):
    return re.sub(r'[^a-z0-9]+', ' ', name.lower()).strip()


def main(out_dir):
    os.makedirs(out_dir, exist_ok=True)
    data = fetch()
    rows = []
    for el in data.get('elements', []):
        t = el.get('tags') or {}
        name = (t.get('name') or '').strip()
        if not name:
            continue
        if el['type'] == 'node':
            lat, lon = el.get('lat'), el.get('lon')
        else:
            c = el.get('center') or {}
            lat, lon = c.get('lat'), c.get('lon')
        if lat is None or lon is None:
            continue
        poi_type = classify(t)
        if not poi_type:
            continue
        # Only the mutual-aid area: within 10 km of one of the towns (the box also reaches Mendota, Earlville...).
        if nearest_town(lat, lon)[1] > 10:
            continue
        # Names that are really an address, and whole rivers or canals (their centre point means nothing).
        if re.search(r'\b\d{5}\b|,\s*IL\b', name) or t.get('waterway') in ('canal', 'river', 'stream', 'ditch', 'drain'):
            continue
        street = ' '.join(x for x in (t.get('addr:housenumber', ''), t.get('addr:street', '')) if x).strip()
        if t.get('addr:unit'):
            street = f"{street} Unit {t['addr:unit']}".strip()
        town, km = nearest_town(lat, lon)
        notes = [kind(t)]
        if t.get('operator') and t['operator'] != name:
            notes.append(f"operator: {t['operator']}")
        phone = t.get('phone') or t.get('contact:phone')
        if phone:
            notes.append(f'phone: {phone}')
        notes.append(f"OpenStreetMap {el['type']}/{el['id']}")
        rows.append({
            'type': poi_type,
            'name': name,
            'lat': round(lat, 6),
            'lon': round(lon, 6),
            'address': street,
            'city': t.get('addr:city', ''),
            'zip': t.get('addr:postcode', ''),
            'notes': ' · '.join(n for n in notes if n),
            'town': town,
            'km': round(km, 1),
            'osm': f"https://www.openstreetmap.org/{el['type']}/{el['id']}",
            'score': (2 if street else 0) + (1 if el['type'] != 'node' else 0) + min(len(t), 20) / 100,
        })

    # The same place is often mapped twice (a point and its building): keep the better one within 200 m.
    rows.sort(key=lambda r: -r['score'])
    kept = []
    for r in rows:
        if any(norm(k['name']) == norm(r['name']) and distance_m(k['lat'], k['lon'], r['lat'], r['lon']) < 200 for k in kept):
            continue
        kept.append(r)
    kept.sort(key=lambda r: (TYPES.index(r['type']), r['town'], r['name'].lower()))

    header = ['Name', 'Latitude', 'Longitude', 'Address', 'City', 'State', 'Zip', 'Notes']
    counts = {}
    for poi_type in TYPES:
        group = [r for r in kept if r['type'] == poi_type]
        counts[poi_type] = len(group)
        if not group:
            continue
        number = [p for p in TYPES if counts.get(p)].index(poi_type) + 1
        fname = os.path.join(out_dir, f"POI {number:02d} - {poi_type.replace('&', 'and')}.csv")
        with open(fname, 'w', newline='', encoding='utf-8') as f:
            w = csv.writer(f)
            w.writerow(header)
            for r in group:
                w.writerow([r['name'], r['lat'], r['lon'], r['address'], r['city'], 'IL' if r['address'] else '', r['zip'], r['notes']])

    with open(os.path.join(out_dir, 'All places - review.csv'), 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['POI type', 'Name', 'Nearest town', 'Km from town', 'Address', 'City', 'Zip', 'Latitude', 'Longitude', 'What it is', 'OpenStreetMap link'])
        for r in kept:
            w.writerow([r['type'], r['name'], r['town'], r['km'], r['address'], r['city'], r['zip'], r['lat'], r['lon'], r['notes'].split(' · ')[0], r['osm']])

    summary = {'elements': len(data.get('elements', [])), 'places': len(kept), 'by_type': counts,
               'by_town': {town: sum(1 for r in kept if r['town'] == town) for town in TOWNS},
               'with_address': sum(1 for r in kept if r['address'])}
    with open(os.path.join(out_dir, 'summary.json'), 'w', encoding='utf-8') as f:
        json.dump(summary, f, indent=2)
    print(json.dumps(summary, indent=2))


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'out')
