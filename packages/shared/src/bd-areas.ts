/** Areas a customer can choose at checkout, per district (the store's own list). Keys are the district names used in the database. */
export const BD_AREAS: Record<string, string[]> = {
  "Bagerhat": ["Bagerhat Sadar", "Chitalmari", "Fakirhat", "Kachua", "Mollahat", "Mongla", "Morrelganj", "Rampal", "Sarankhola"],
  "Bandarban": ["Alikadam", "Bandarban Sadar", "Lama", "Naikhongchhari", "Rowangchhari", "Ruma", "Thanchi"],
  "Barguna": ["Amtali", "Bamna", "Barguna Sadar", "Betagi", "Patharghata", "Taltali"],
  "Barishal": ["Agailjhara", "Airport", "Babuganj", "Bakerganj", "Banaripara", "Bandar", "Barishal Sadar", "Gournadi", "Hizla", "Kotwali", "Mehendiganj", "Muladi", "Wazirpur"],
  "Bhola": ["Bhola Sadar", "Borhanuddin", "Char Fasson", "Daulatkhan", "Lalmohan", "Manpura", "Tazumuddin"],
  "Bogura": ["Adamdighi", "Bogura Sadar", "Dhunat", "Dupchanchia", "Gabtali", "Kahaloo", "Nandigram", "Sariakandi", "Shahjahanpur", "Sherpur", "Shibganj", "Sonatala"],
  "Brahmanbaria": ["Akhaura", "Ashuganj", "Bancharampur", "Bijoynagar", "Brahmanbaria Sadar", "Kasba", "Nabinagar", "Nasirnagar", "Sarail"],
  "Chandpur": ["Chandpur Sadar", "Faridganj", "Haimchar", "Hajiganj", "Kachua", "Matlab North", "Matlab South", "Shahrasti"],
  "Chapainababganj": ["Bholahat", "Gomastapur", "Nachole", "Nawabganj Sadar", "Shibganj"],
  "Chattogram": ["Akbar Shah", "Anwara", "Bakalia", "Bandar", "Banshkhali", "Bayezid Bostami", "Boalkhali", "Chandanaish", "Chandgaon", "Double Mooring", "Fatikchhari", "Hathazari", "Karnaphuli", "Khulshi", "Kotwali", "Lohagara", "Mirsharai", "Pahartali", "Patenga", "Patiya", "Port", "Rangunia", "Raozan", "Sadarghat", "Sandwip", "Satkania", "Sitakunda"],
  "Chuadanga": ["Alamdanga", "Chuadanga Sadar", "Damurhuda", "Jibannagar"],
  "Cox's Bazar": ["Chakaria", "Cox's Bazar Sadar", "Eidgaon", "Kutubdia", "Maheshkhali", "Pekua", "Ramu", "Teknaf", "Ukhiya"],
  "Cumilla": ["Barura", "Brahmanpara", "Burichang", "Chandina", "Chauddagram", "Cumilla Sadar", "Cumilla Sadar South", "Daudkandi", "Debidwar", "Homna", "Laksam", "Lalmai", "Manoharganj", "Meghna", "Muradnagar", "Nangalkot", "Titas"],
  "Dhaka": ["Adabor", "Airport", "Badda", "Banani", "Bangshal", "Biman Bandar", "Cantonment", "Chawkbazar", "Dakshinkhan", "Darus Salam", "Demra", "Dhamrai", "Dhanmondi", "Dohar", "Gulshan", "Hazaribagh", "Jatrabari", "Kadamtali", "Kafrul", "Kamrangirchar", "Keraniganj", "Khilgaon", "Khilkhet", "Lalbagh", "Mirpur", "Mohammadpur", "Motijheel", "Nawabganj", "New Market", "Pallabi", "Paltan", "Ramna", "Rampura", "Sabujbagh", "Savar", "Shah Ali", "Shahbagh", "Sher-e-Bangla Nagar", "Shyampur", "Sutrapur", "Tejgaon", "Tejgaon Industrial Area", "Turag", "Uttara", "Uttarkhan", "Wari"],
  "Dinajpur": ["Biral", "Birampur", "Birganj", "Bochaganj", "Chirirbandar", "Dinajpur Sadar", "Fulbari", "Ghoraghat", "Hakimpur", "Kaharole", "Khansama", "Nawabganj", "Parbatipur"],
  "Faridpur": ["Alfadanga", "Bhanga", "Boalmari", "Charbhadrasan", "Faridpur Sadar", "Madhukhali", "Nagarkanda", "Sadarpur", "Saltha"],
  "Feni": ["Chhagalnaiya", "Daganbhuiyan", "Feni Sadar", "Fulgazi", "Parshuram", "Sonagazi"],
  "Gaibandha": ["Fulchhari", "Gaibandha Sadar", "Gobindaganj", "Palashbari", "Sadullapur", "Saghata", "Sundarganj"],
  "Gazipur": ["Gazipur Sadar", "Joydebpur", "Kaliakair", "Kaliganj", "Kapasia", "Kashimpur", "Konabari", "Sreepur", "Tongi East", "Tongi West"],
  "Gopalganj": ["Gopalganj Sadar", "Kashiani", "Kotalipara", "Muksudpur", "Tungipara"],
  "Habiganj": ["Ajmiriganj", "Bahubal", "Baniachong", "Chunarughat", "Habiganj Sadar", "Lakhai", "Madhabpur", "Nabiganj", "Shayestaganj"],
  "Jamalpur": ["Bakshiganj", "Dewanganj", "Islampur", "Jamalpur Sadar", "Madarganj", "Melandaha", "Sarishabari"],
  "Jashore": ["Abhaynagar", "Bagherpara", "Chaugachha", "Jashore Sadar", "Jhikargachha", "Keshabpur", "Manirampur", "Sharsha"],
  "Jhalokati": ["Jhalokati Sadar", "Kathalia", "Nalchity", "Rajapur"],
  "Jhenaidah": ["Harinakunda", "Jhenaidah Sadar", "Kaliganj", "Kotchandpur", "Maheshpur", "Shailkupa"],
  "Joypurhat": ["Akkelpur", "Joypurhat Sadar", "Kalai", "Khetlal", "Panchbibi"],
  "Khagrachhari": ["Dighinala", "Guimara", "Khagrachhari Sadar", "Lakshmichhari", "Mahalchhari", "Manikchhari", "Matiranga", "Panchhari", "Ramgarh"],
  "Khulna": ["Batiaghata", "Dacope", "Daulatpur", "Dighalia", "Dumuria", "Harintana", "Khalishpur", "Khan Jahan Ali", "Khulna Sadar", "Koyra", "Paikgachha", "Phultala", "Rupsa", "Sonadanga", "Terokhada"],
  "Kishoreganj": ["Austagram", "Bajitpur", "Bhairab", "Hossainpur", "Itna", "Karimganj", "Katiadi", "Kishoreganj Sadar", "Mithamain", "Nikli", "Pakundia", "Tarail"],
  "Kurigram": ["Bhurungamari", "Char Rajibpur", "Chilmari", "Kurigram Sadar", "Nageshwari", "Phulbari", "Rajarhat", "Raumari", "Ulipur"],
  "Kushtia": ["Bheramara", "Daulatpur", "Khoksa", "Kumarkhali", "Kushtia Sadar", "Mirpur"],
  "Lakshmipur": ["Kamalnagar", "Lakshmipur Sadar", "Raipur", "Ramganj", "Ramgati"],
  "Lalmonirhat": ["Aditmari", "Hatibandha", "Kaliganj", "Lalmonirhat Sadar", "Patgram"],
  "Madaripur": ["Dasar", "Kalkini", "Madaripur Sadar", "Rajoir", "Shibchar"],
  "Magura": ["Magura Sadar", "Mohammadpur", "Shalikha", "Sreepur"],
  "Manikganj": ["Daulatpur", "Ghior", "Harirampur", "Manikganj Sadar", "Saturia", "Shibalaya", "Singair"],
  "Meherpur": ["Gangni", "Meherpur Sadar", "Mujibnagar"],
  "Moulvibazar": ["Barlekha", "Juri", "Kamalganj", "Kulaura", "Moulvibazar Sadar", "Rajnagar", "Sreemangal"],
  "Munshiganj": ["Gazaria", "Lohajang", "Munshiganj Sadar", "Sirajdikhan", "Srinagar", "Tongibari"],
  "Mymensingh": ["Bhaluka", "Dhobaura", "Fulbaria", "Gaffargaon", "Gauripur", "Haluaghat", "Ishwarganj", "Muktagachha", "Mymensingh Sadar", "Nandail", "Phulpur", "Tarakanda", "Trishal"],
  "Naogaon": ["Atrai", "Badalgachhi", "Dhamoirhat", "Mahadebpur", "Manda", "Naogaon Sadar", "Niamatpur", "Patnitala", "Porsha", "Raninagar", "Sapahar"],
  "Narail": ["Kalia", "Lohagara", "Narail Sadar"],
  "Narayanganj": ["Araihazar", "Bandar", "Fatullah", "Narayanganj Sadar", "Rupganj", "Siddhirganj", "Sonargaon"],
  "Narsingdi": ["Belabo", "Monohardi", "Narsingdi Sadar", "Palash", "Raipura", "Shibpur"],
  "Natore": ["Bagatipara", "Baraigram", "Gurudaspur", "Lalpur", "Naldanga", "Natore Sadar", "Singra"],
  "Netrakona": ["Atpara", "Barhatta", "Durgapur", "Kalmakanda", "Kendua", "Khaliajuri", "Madan", "Mohanganj", "Netrokona Sadar", "Purbadhala"],
  "Nilphamari": ["Dimla", "Domar", "Jaldhaka", "Kishoreganj", "Nilphamari Sadar", "Saidpur"],
  "Noakhali": ["Begumganj", "Chatkhil", "Companiganj", "Hatiya", "Kabirhat", "Noakhali Sadar", "Senbagh", "Sonaimuri", "Subarnachar"],
  "Pabna": ["Atgharia", "Bera", "Bhangura", "Chatmohar", "Faridpur", "Ishwardi", "Pabna Sadar", "Santhia", "Sujanagar"],
  "Panchagarh": ["Atwari", "Boda", "Debiganj", "Panchagarh Sadar", "Tetulia"],
  "Patuakhali": ["Bauphal", "Dashmina", "Dumki", "Galachipa", "Kalapara", "Mirzaganj", "Patuakhali Sadar", "Rangabali"],
  "Pirojpur": ["Bhandaria", "Indurkani", "Mathbaria", "Nazirpur", "Nesarabad (Swarupkati)", "Pirojpur Sadar", "Zianagar"],
  "Rajbari": ["Baliakandi", "Goalanda", "Kalukhali", "Pangsha", "Rajbari Sadar"],
  "Rajshahi": ["Bagha", "Bagmara", "Boalia", "Charghat", "Durgapur", "Godagari", "Mohanpur", "Motihar", "Paba", "Puthia", "Rajpara", "Shah Makhdum", "Tanore"],
  "Rangamati": ["Baghaichhari", "Barkal", "Belaichhari", "Juraichhari", "Kaptai", "Kawkhali", "Langadu", "Naniarchar", "Rajasthali", "Rangamati Sadar"],
  "Rangpur": ["Badarganj", "Gangachara", "Haragachh", "Kaunia", "Mithapukur", "Pirgachha", "Pirganj", "Rangpur Sadar", "Taraganj"],
  "Satkhira": ["Assasuni", "Debhata", "Kaliganj", "Satkhira Sadar", "Shyamnagar", "Tala"],
  "Shariatpur": ["Bhedarganj", "Damudya", "Gosairhat", "Naria", "Shariatpur Sadar", "Zajira"],
  "Sherpur": ["Jhenaigati", "Nakla", "Nalitabari", "Sherpur Sadar", "Sreebardi"],
  "Sirajganj": ["Belkuchi", "Chauhali", "Kamarkhanda", "Kazipur", "Raiganj", "Shahjadpur", "Sirajganj Sadar", "Tarash", "Ullahpara"],
  "Sunamganj": ["Bishwambharpur", "Chhatak", "Derai", "Dharamapasha", "Dowarabazar", "Jagannathpur", "Jamalganj", "Madhyanagar", "Sulla", "Sunamganj Sadar", "Tahirpur"],
  "Sylhet": ["Balaganj", "Beanibazar", "Bishwanath", "Companiganj", "Fenchuganj", "Golapganj", "Gowainghat", "Jaintiapur", "Jalalabad", "Kanaighat", "Kotwali", "Moglabazar", "Osmaninagar", "Shahporan", "South Surma", "Sylhet Sadar", "Zakiganj"],
  "Tangail": ["Basail", "Bhuapur", "Delduar", "Dhanbari", "Ghatail", "Gopalpur", "Kalihati", "Madhupur", "Mirzapur", "Nagarpur", "Sakhipur", "Tangail Sadar"],
  "Thakurgaon": ["Baliadangi", "Haripur", "Pirganj", "Ranishankail", "Thakurgaon Sadar"],
};

/** The Police station that serves an area, where its name in the database is not the area's name. The station decides the delivery charge. */
const AREA_STATIONS: Record<string, Record<string, string>> = {
  "Bagerhat": { "Morrelganj": "Morelganj", "Sarankhola": "Sharankhola" },
  "Bandarban": { "Naikhongchhari": "Naikkhongchhari" },
  "Barishal": { "Barishal Sadar": "Barishal Sadar (Kotwali)", "Kotwali": "Barishal Sadar (Kotwali)", "Gournadi": "Gaurnadi", "Hizla": "Hijla", "Wazirpur": "Ujirpur" },
  "Bhola": { "Char Fasson": "Charfasson", "Manpura": "Monpura" },
  "Bogura": { "Dupchanchia": "Dupchachia", "Shahjahanpur": "Shajahanpur" },
  "Brahmanbaria": { "Bancharampur": "Banchharampur" },
  "Chandpur": { "Matlab North": "Matlab Uttar", "Matlab South": "Matlab Dakkhin" },
  "Chapainababganj": { "Nawabganj Sadar": "Chapainawabganj Sadar" },
  "Chattogram": { "Bayezid Bostami": "Bayazid Bostami", "Mirsharai": "Mirsarai", "Port": "Bandar" },
  "Cox's Bazar": { "Cox's Bazar Sadar": "Coxs Bazar Sadar", "Ukhiya": "Ukhia" },
  "Cumilla": { "Cumilla Sadar": "Adarsha Sadar", "Cumilla Sadar South": "Sadar Dakkhin" },
  "Dhaka": { "Biman Bandar": "Airport", "Mirpur": "Mirpur Model", "Paltan": "Paltan Model", "Ramna": "Ramna Model", "Uttara": "Uttara West" },
  "Dinajpur": { "Biral": "Birol", "Nawabganj": "Nababganj" },
  "Faridpur": { "Charbhadrasan": "Char Bhadrasan" },
  "Feni": { "Parshuram": "Parashuram" },
  "Gazipur": { "Joydebpur": "Gazipur Sadar" },
  "Jashore": { "Bagherpara": "Bagharpara" },
  "Jhalokati": { "Jhalokati Sadar": "Jhalokathi Sadar", "Kathalia": "Kanthalia", "Nalchity": "Nalchhity" },
  "Jhenaidah": { "Harinakunda": "Harinakundu" },
  "Khagrachhari": { "Lakshmichhari": "Lakkhichhari" },
  "Kurigram": { "Char Rajibpur": "Rajibpur", "Raumari": "Roumari" },
  "Manikganj": { "Shibalaya": "Shibalay" },
  "Moulvibazar": { "Barlekha": "Baralekha" },
  "Munshiganj": { "Lohajang": "Louhajang", "Srinagar": "Sreenagar" },
  "Mymensingh": { "Gaffargaon": "Gafargaon", "Gauripur": "Gouripur", "Phulpur": "Fulpur" },
  "Narayanganj": { "Fatullah": "Narayanganj Sadar", "Siddhirganj": "Narayanganj Sadar" },
  "Narsingdi": { "Monohardi": "Manohardi" },
  "Netrakona": { "Netrokona Sadar": "Netrakona Sadar" },
  "Noakhali": { "Senbagh": "Senbag" },
  "Panchagarh": { "Atwari": "Atowari", "Tetulia": "Tentulia" },
  "Pirojpur": { "Nesarabad (Swarupkati)": "Nesarabad (Swarupkathi)", "Zianagar": "Indurkani" },
  "Rangamati": { "Juraichhari": "Jurachhari" },
  "Satkhira": { "Assasuni": "Ashashuni" },
  "Sirajganj": { "Chauhali": "Chouhali", "Raiganj": "Rayganj", "Ullahpara": "Ullapara" },
  "Sunamganj": { "Dharamapasha": "Dharmapasha", "Sulla": "Shalla" },
  "Sylhet": { "Jaintiapur": "Jaintapur", "Moglabazar": "Mogla Bazar", "Shahporan": "Shah Paran", "South Surma": "Dakkhin Surma" },
  "Tangail": { "Bhuapur": "Bhuanpur" },
};

/** Seeded Police stations that are not on the store's area list, so checkout does not offer them. Staff can still choose them. */
const NOT_OFFERED: Record<string, string[]> = {
  "Barishal": ["Kawnia"],
  "Chattogram": ["Chawkbazar", "EPZ", "Halishahar", "Panchlaish"],
  "Dhaka": ["Bhashantek", "Gandaria", "Hatirjheel", "Kalabagan", "Kotwali", "Mugda", "Rupnagar", "Shahjahanpur", "Uttara East", "Vatara"],
  "Gazipur": ["Basan", "Gachha", "Pubail"],
  "Khulna": ["Aranghata", "Labanchara"],
  "Kishoreganj": ["Kuliarchar"],
  "Mymensingh": ["Bidyaganj", "Charpara", "Churkhai", "Dapunia", "Kotwali Model", "Paranganj", "Shambhuganj", "Sutiakhali"],
  "Pirojpur": ["Kawkhali"],
  "Rajshahi": ["Airport", "Belpukur", "Chandrima", "Damkura", "Karnahar", "Kashiadanga", "Katakhali"],
  "Rangpur": ["Hajirhat", "Kotwali", "Mahiganj", "Parshuram", "Tajhat"],
  "Satkhira": ["Kalaroa"],
  "Sunamganj": ["Shantiganj"],
  "Sylhet": ["Airport", "Gazi Burhan Uddin", "Jalalpur", "North Surma", "Shahi Eidgah"],
};

const DISTRICT_LABELS: Record<string, string> = { Chapainababganj: 'Chapainawabganj', Netrakona: 'Netrokona' };
/** The spelling shown to customers; the database name stays the value. */
export const districtLabel = (district: string) => DISTRICT_LABELS[district] ?? district;

/**
 * The areas to offer in a district, each with the active Police station that serves it. An area is left out while its station is switched off.
 * Stations an Admin added or renamed are offered under their own name.
 */
export function areaOptions(district: string, stations: { id: string; name: string }[]): { name: string; policeStationId: string }[] {
  const ids = new Map(stations.map((s) => [s.name, s.id])); const skip = new Set(NOT_OFFERED[district]); const used = new Set<string>();
  const options = (BD_AREAS[district] ?? []).flatMap((name) => {
    const id = ids.get(name) ?? ids.get(AREA_STATIONS[district]?.[name] ?? '');
    if (!id) return [];
    used.add(id); return [{ name, policeStationId: id }];
  });
  for (const s of stations) if (!used.has(s.id) && !skip.has(s.name)) options.push({ name: s.name, policeStationId: s.id });
  return options.sort((a, b) => a.name.localeCompare(b.name));
}
