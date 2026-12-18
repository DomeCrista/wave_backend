// Objects of the LowPoly_City_01 kit kept for the scene's surroundings (GUI-052), by role. Read by build-city-model.mjs only:
// the roles travel inside city.bin, where gui/wave/src/city.js reads them. `source` is the kit's base name; every kept object has
// its street side (doors, shop signs, drive) on +z in the kit, so `front` is '+z' for all. `max` caps the triangles (simplified).
const of=(kind,ids,extra={})=>ids.map(id=>({id,source:id,kind,front:'+z',...extra}));
export const CATALOG=[
  // Road pieces, 12 m wide: 2 lanes of 3.82 m between the centre line (x = 0) and the edge lines (x = +-3.82), pavements from 4 to 6 m.
  // road_a_04 is a T junction opening on +x (the scene's left; turned half round for the right).
  ...of('road',['road_a_02','road_a_03','road_a_04','road_a_13']),
  // City: shop houses 10-15 m wide, apartment blocks and towers, public buildings, stalls of 5 m.
  ...of('shop',['musicshop','postoffice','policestation','boutique','restaurant','flowers','antiques','travel_agency','watches','hotel_b','businesscenter','bank'],{max:5000}),
  ...of('tower',['highlivingbuilding_a','highlivingbuilding_b','highlivingbuilding_c','highlivingbuilding_d','skyscraper_a','skyscraper_b','skyscraper_c'],{max:6000}),
  ...of('civic',['government_a','hospital_a','school_a','supermarket_a','supermarket_b']),
  ...of('kiosk',['caffeeshop','ice-cream','milk','fruitshop','sport'],{max:2500}),
  ...of('park',['park_b','park_d','park_f','park_g'],{max:2500}),
  ...of('parking',['parking_area_d','parking_area_e','parking_area_f']),
  // Outskirts and countryside.
  ...of('house',['house_01','house_02','house_03','house_04','house_05','house_06','house_07','house_08','house_09','house_10','house_15'],{max:4500}),
  ...of('farm',['farmbuilding_05','farmbuilding_08'],{max:4000}),
  ...of('gas',['gasstation_a','gasstation_b'],{max:4000}),
  // Industry.
  ...of('factory',['factorybuilding_a','factorybuilding_b','factorybuilding_c']),
  ...of('tank',['factorystructure_a','factorystructure_b','farmstractures_20','farmstractures_26','farmstractures_27','farmstractures_28'],{max:2500}),
  ...of('vehicle',['truck','car_a','car_g','jeep_c'],{max:2000}),
  ...of('prop',['props_40','props_41','props_50','props_67','cratebox_a001','barrel_b001'],{max:1500}),
  ...of('fence',['fence_g001','fence_o001']),
  ...['tree_81','tree.001_73','tree.002_69','tree.003_62','tree.004_55','tree.005_53','tree.006_38','tree.007_34','tree.008_31','tree.009_191','tree.010_151',
    'tree.011_148','tree.012_143','tree.013_138','tree.014_131','tree.016_115','tree.017_104','tree.019_100'].map((source,i)=>({id:`tree_${i}`,source,kind:'tree',front:'+z',max:1200})),
  ...of('furniture',['bench_b002','streetsign_a004','mailbox_a003']),
];
