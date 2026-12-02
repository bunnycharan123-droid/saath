// Builds a tiny synthetic GTFS feed (NOT real TGSRTC data) to test the importer.
const AdmZip = require('adm-zip');
const z = new AdmZip();
const f = (n, s) => z.addFile(n, Buffer.from(s.trim() + '\n'));
f('agency.txt', 'agency_id,agency_name,agency_url,agency_timezone\nSAMPLE,Sample Transit,https://example.org,Asia/Kolkata');
f('feed_info.txt', 'feed_publisher_name,feed_publisher_url,feed_lang,feed_version\nSample,https://example.org,en,TEST-1');
f('calendar.txt', 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,1,0,20260101,20271231\nSUN,0,0,0,0,0,0,1,20260101,20271231');
f('routes.txt', 'route_id,agency_id,route_short_name,route_long_name,route_type\nR216,SAMPLE,216K,"Kukatpally - Hitec City, via KPHB",3\nR10,SAMPLE,10H,Secunderabad - Kondapur,3');
f('stops.txt', [
  'stop_id,stop_name,stop_lat,stop_lon',
  'S1,KUKATPALLY BUS STOP,17.4940,78.3990', 'S2,KPHB COLONY,17.4845,78.3895', 'S3,HITEC CITY,17.4440,78.3780',
  'S4,"SECUNDERABAD, RATHIFILE",17.4395,78.4990', 'S5,AMEERPET X ROADS,17.4370,78.4480', 'S6,KONDAPUR,17.4700,78.3575',
  'S7,AMEENPUR,17.5300,78.3200', 'S8,FARAWAY VILLAGE,16.9,79.1'
].join('\n'));
const trips = ['trip_id,route_id,service_id'], st = ['trip_id,arrival_time,departure_time,stop_id,stop_sequence'];
const t = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`;
let n = 0;
for (let m = 6 * 60; m <= 22 * 60; m += m >= 480 && m <= 630 ? 8 : 20) {
  const id = 'T216_' + n++; trips.push(`${id},R216,WK`);
  st.push(`${id},${t(m)},${t(m)},S1,1`, `${id},${t(m + 6)},${t(m + 6)},S2,2`, `${id},${t(m + 34)},${t(m + 34)},S3,3`, `${id},${t(m + 50)},${t(m + 50)},S7,4`);
}
for (let m = 7 * 60; m <= 21 * 60; m += 30) {
  const id = 'T10_' + n++; trips.push(`${id},R10,WK`);
  st.push(`${id},${t(m)},${t(m)},S4,1`, `${id},${t(m + 22)},${t(m + 22)},S5,2`, `${id},${t(m + 61)},${t(m + 61)},S6,3`, `${id},${t(m + 90)},${t(m + 90)},S7,4`);
}
trips.push('TSUN,R216,SUN'); st.push('TSUN,09:00:00,09:00:00,S1,1', 'TSUN,09:30:00,09:30:00,S3,2');
f('trips.txt', trips.join('\n')); f('stop_times.txt', st.join('\n'));
z.writeZip(process.argv[2] || __dirname + '/fixtures/mini-gtfs.zip');
console.log('written');
