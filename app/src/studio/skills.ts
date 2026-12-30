/**
 * Tools and methods by name, with the other ways they get written. Only names
 * that mean one thing are here: a word like "excel" or "go" needs its usual
 * spelling to count.
 */
type Field = 'software' | 'data' | 'electrical' | 'mechanical' | 'aerospace' | 'civil' | 'science' | 'finance' | 'general';
const LIST: Record<Field, string> = {
  software: `Python; Java; JavaScript=JS|ECMAScript; TypeScript=TS; C++=CPP; C#=CSharp|C Sharp; C=~C; Go=~Go|Golang; Rust=~Rust; Ruby=~Ruby; Ruby on Rails=~Rails; PHP; Swift=~Swift; Kotlin; Scala=~Scala; R=~R; Perl; Haskell; OCaml; Lua; Dart=~Dart; Bash=Shell scripting|Shell scripts; PowerShell; HTML=HTML5; CSS=CSS3; Sass=SCSS; React=~React|React.js|ReactJS; React Native; Next.js=NextJS; Vue=Vue.js|VueJS; Angular=~Angular|AngularJS; Svelte; Node.js=NodeJS|~Node; Express=~Express|Express.js|ExpressJS; Django; Flask=~Flask; FastAPI; Spring Boot=SpringBoot; .NET=dotnet|ASP.NET; GraphQL; REST APIs=REST API|RESTful|RESTful APIs|~REST; gRPC; WebSockets=WebSocket; Tailwind CSS=Tailwind|TailwindCSS; SQL; PostgreSQL=Postgres; MySQL; SQLite; MongoDB=~Mongo; Redis; DynamoDB; Cassandra; Elasticsearch; Firebase; Supabase; Kafka=Apache Kafka; RabbitMQ; Docker; Kubernetes=K8s; Terraform; Ansible; Jenkins; GitHub Actions; GitLab CI; CI/CD=CICD|continuous integration|continuous deployment; AWS=Amazon Web Services; EC2; S3; AWS Lambda=~Lambda; GCP=Google Cloud|Google Cloud Platform; Azure=Microsoft Azure; Linux; Unix; Git; GitHub; GitLab; Jira; Figma; Unity=~Unity|Unity3D; Unreal Engine; OpenGL; Vulkan=~Vulkan; Android; iOS; SwiftUI; Jetpack Compose; Flutter=~Flutter; Selenium=~Selenium; Playwright; Cypress=~Cypress; Jest=~Jest; pytest; JUnit; unit tests=unit testing|unit test; automated testing=test automation|automated tests; integration tests=integration testing; Agile=Scrum; microservices=microservice; distributed systems; multithreading=multi-threading|concurrency; object-oriented programming=OOP|object oriented programming|object-oriented design; data structures; algorithms; Assembly=assembly language|x86 assembly|ARM assembly; Grafana; Prometheus; Datadog; Splunk; OAuth; Webpack; Vite=~Vite; Redux; LangChain; LLMs=large language models|LLM; penetration testing=pentesting; Wireshark; Burp Suite; Nmap`,
  data: `NumPy; pandas; scikit-learn=sklearn; PyTorch; TensorFlow; Keras; XGBoost; OpenCV; Hugging Face=HuggingFace; machine learning=ML; deep learning; computer vision; natural language processing=NLP; reinforcement learning; Spark=~Spark|Apache Spark|PySpark; Hadoop; Airflow=Apache Airflow; dbt; Snowflake=~Snowflake; BigQuery; Databricks; Redshift; ETL; Tableau; Power BI=PowerBI; Looker=~Looker; Matplotlib; seaborn; Jupyter=Jupyter Notebook; SAS=~SAS; SPSS; Stata; A/B testing=A/B tests|AB testing; statistics; regression=linear regression|logistic regression; time series; gradient boosting=gradient-boosted|gradient boosted|LightGBM|CatBoost; random forest=random forests|random-forest; data visualization=data visualisation; CUDA; ROS=~ROS|ROS 2|ROS2; SLAM=~SLAM; Gazebo=~Gazebo; Kalman filter=Kalman filters|Kalman filtering`,
  electrical: `Verilog; SystemVerilog=System Verilog; VHDL; FPGA=FPGAs; ASIC=ASICs; Vivado; Quartus; UVM; RTL=RTL design; Altium=Altium Designer; KiCad; EAGLE=~EAGLE|Autodesk Eagle; Cadence Virtuoso=Virtuoso; OrCAD; Allegro=~Allegro; LTspice=LTSpice; SPICE=~SPICE|PSpice|HSPICE; ModelSim; PCB design=PCB|PCBs|PCB layout|printed circuit board; schematic capture; soldering; oscilloscopes=oscilloscope; logic analyzers=logic analyzer; multimeters=multimeter; spectrum analyzers=spectrum analyzer; function generators=function generator; Arduino; Raspberry Pi; ESP32; STM32; microcontrollers=microcontroller|MCU|MCUs; embedded C; embedded systems=embedded software|embedded development; firmware; FreeRTOS; RTOS=real-time operating system; I2C=I²C; SPI=~SPI; UART; CAN bus=~CAN|CANbus; USB; Ethernet; Bluetooth=BLE|Bluetooth Low Energy; RF=~RF|radio frequency; signal processing=DSP|digital signal processing; power electronics; motor control; analog design=analog circuit design|analog circuits; digital design=digital logic; signal integrity; EMI=EMC|EMI/EMC; PLC=PLCs|programmable logic controllers; ladder logic; SCADA; LabVIEW; Simulink; MATLAB; HFSS; Synopsys; PrimeTime; static timing analysis`,
  mechanical: `SolidWorks=Solid Works; AutoCAD; CATIA; Creo=PTC Creo; Siemens NX=~NX|Unigraphics; Fusion 360=Autodesk Fusion; Inventor=Autodesk Inventor|~Inventor; Onshape; Revit; Ansys=ANSYS Mechanical|ANSYS Fluent; Abaqus; Nastran=MSC Nastran|NX Nastran; HyperMesh; COMSOL; STAR-CCM+=STAR-CCM; OpenFOAM; FEA=finite element analysis|finite element; CFD=computational fluid dynamics; CAD=computer-aided design|3D modeling|3D modelling; CAM=~CAM|computer-aided manufacturing|Mastercam; GD&T=geometric dimensioning and tolerancing; DFM=DFMA|design for manufacturing|design for manufacturability; 3D printing=3D printed|additive manufacturing|FDM; CNC machining=CNC|CNC mill|CNC milling; machining=lathe|manual mill|milling; laser cutting=laser cutter; injection molding=injection moulding; sheet metal; welding=TIG welding|MIG welding; tolerance analysis=tolerance stack-up|tolerance stackup; FMEA=DFMEA|PFMEA; root cause analysis=root-cause analysis; Lean manufacturing=~Lean; Six Sigma; Kaizen; 5S=~5S; Minitab; statistical process control=SPC; heat transfer; thermal analysis=thermal model|thermal models|thermal modeling|thermal modelling; thermodynamics; fluid mechanics; HVAC; hydraulics=hydraulic; pneumatics=pneumatic; composites=composite layup|carbon fiber; strain gauges=strain gauge; thermocouples=thermocouple; load cells=load cell; data acquisition=DAQ; vibration testing; tensile testing; BOM=bill of materials; PLM=Teamcenter|Windchill; mechanism design; P&ID=P&IDs`,
  aerospace: `STK=Systems Tool Kit; GMAT=~GMAT; XFOIL; XFLR5; OpenVSP; wind tunnel=wind tunnel testing; propulsion; aerodynamics; flight dynamics; orbital mechanics=astrodynamics; guidance, navigation and control=GNC|GN&C; avionics; flight test=flight testing; structural analysis; stress analysis; thermal vacuum=TVAC; OpenRocket; RASAero; systems engineering; requirements verification=verification and validation|V&V; DO-178C; AS9100; CubeSat=CubeSats; PX4; ArduPilot; UAV=UAVs|drone|drones; MBSE; SysML; DOORS=IBM DOORS`,
  civil: `ArcGIS=ArcGIS Pro|ArcPro|ArcMap|ArcGIS Online|Esri ArcGIS|~Esri; QGIS; GIS=~GIS|geographic information systems|geographic information system; Civil 3D=AutoCAD Civil 3D|Civil3D|~C3D; SAP2000=SAP 2000; ETABS; STAAD=STAAD.Pro|STAAD Pro; RISA=~RISA|RISA-3D; HEC-RAS=HECRAS; HEC-HMS; EPANET; SWMM=~SWMM|StormCAD; MicroStation; Bluebeam=Bluebeam Revu; Procore; Primavera P6=Primavera; Microsoft Project=MS Project; surveying=land surveying; AASHTO; ACI 318=~ACI; geotechnical; structural design; stormwater; traffic engineering; LEED`,
  science: `Aspen Plus=Aspen HYSYS|HYSYS|Aspen Tech|AspenTech; ChemCAD=CHEMCAD; HPLC; GC-MS=GC/MS|gas chromatography; mass spectrometry=~MS spectrometry|LC-MS|LC/MS; PCR=~PCR|qPCR|RT-PCR; cell culture=tissue culture|mammalian cell culture; ELISA; Western blot=western blotting|Western blots; flow cytometry=FACS; SDS-PAGE; gel electrophoresis; spectroscopy=UV-Vis|FTIR|Raman spectroscopy; microscopy=confocal microscopy|fluorescence microscopy|SEM imaging; CRISPR=CRISPR-Cas9; DNA extraction=DNA isolation; sterile technique=aseptic technique; GMP=cGMP|good manufacturing practice|good manufacturing practices; GLP=good laboratory practice; ImageJ=FIJI; GraphPad Prism=GraphPad; SnapGene; JMP=~JMP; design of experiments=DoE|DOE design of experiments; titration; chromatography; bioreactors=bioreactor; process simulation; mass balance=mass and energy balance|material balance`,
  finance: `Excel=~Excel|Microsoft Excel|MS Excel; VBA=Excel VBA; PowerPoint=Microsoft PowerPoint; Bloomberg Terminal; Capital IQ=CapIQ|S&P Capital IQ; FactSet; PitchBook; Morningstar; financial modeling=financial modelling|financial models|financial model; DCF=discounted cash flow; LBO=leveraged buyout; comparable companies=trading comps|comparable company analysis|comps analysis; valuation=valuations; M&A=mergers and acquisitions; financial statements=three-statement model; equity research; portfolio management; risk management; derivatives; options pricing=Black-Scholes; fixed income; Monte Carlo=Monte Carlo simulation; quantitative analysis; accounting; GAAP=US GAAP; auditing=internal audit|external audit|financial audit|audit experience; QuickBooks; SAP=~SAP; forecasting; budgeting; variance analysis; Alteryx; due diligence; Salesforce; HubSpot`,
  general: `technical writing; public speaking; project management; Notion=~Notion; Confluence; WordPress; Canva; Google Analytics=GA4; Microsoft Office=MS Office|Microsoft Office Suite|Office Suite|Office 365|Microsoft 365; Word=~Word|Microsoft Word|MS Word; Outlook=~Outlook|Microsoft Outlook; Visio=Microsoft Visio; Microsoft Teams=~Teams; Google Sheets; Google Workspace=G Suite; LaTeX`,
};

export interface Skill { name: string; field: Field }
/** `starts` are the first words of its forms: without one of them in the text, the slower pattern needn't run. */
const ALL: { skill: Skill; re: RegExp; starts: string[] }[] = [];
const starts = (forms: readonly string[]): string[] => [...new Set(forms.map((f) => f.toLowerCase().split(' ')[0]!))];
const safe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s-]+');
/** Words that also mean something ordinary only count in this exact spelling, and not at the start of a sentence. */
const EXACT = new Set(['C', 'R', 'Go', 'Word', 'Outlook', 'Teams']);
for (const [field, text] of Object.entries(LIST) as [Field, string][]) for (const item of text.split(';')) {
  const [name, others = ''] = item.trim().split('=') as [string, string?];
  const forms = [name.replace(/^~/, ''), ...others.split('|').filter(Boolean)];
  // A form with ~ has to be spelled exactly that way, capitals included.
  const strict = new Set(forms.filter((f) => f.startsWith('~')).map((f) => f.slice(1)));
  const loose = [...new Set(forms.map((f) => f.replace(/^~/, '')))].filter((f) => !strict.has(f));
  const edge = (body: string): string => `(?<![\\p{L}\\d+#./-])(?:${body})(?![\\p{L}\\d+#]|\\.\\p{L}|-\\p{L})`;
  const skill = { name, field };
  const small = loose.filter((f) => f.length <= 3), big = loose.filter((f) => f.length > 3);
  if (big.length) ALL.push({ skill, re: new RegExp(edge(big.map(safe).join('|')), 'giu'), starts: starts(big) });
  const cased = [...small, ...strict];
  if (cased.length) ALL.push({ skill, re: new RegExp(edge(cased.map(safe).join('|')), 'gu'), starts: starts(cased) });
}

const lineAt = (text: string, i: number): string => text.slice(text.lastIndexOf('\n', i) + 1, (text.indexOf('\n', i) + 1 || text.length + 1) - 1);
/** Two names that are usually something else: putting parts together, and a credit card. */
const LANGUAGES = /(?<![\w+#])(C|C\+\+|Python|Java|Rust|Perl|Verilog|VHDL|MATLAB)(?![\w+#])/;
const assembly = (text: string, i: number): boolean => /\s*,|\s*$|\s*[/)]/y.test(text.slice(i + 8)) && LANGUAGES.test(lineAt(text, i));
/** Regression testing is checking software again, not statistics. */
const regression = (text: string, i: number): boolean => !/^regression[\s-]+(test|suite|bug|check|automation)|^regressions/i.test(text.slice(i, i + 40)) && !/\b(unit|integration|smoke|functional)\b[^.\n]{0,30}$/i.test(text.slice(Math.max(0, i - 45), i));
const GUARD: Record<string, (text: string, i: number) => boolean> = {
  Regression: regression, regression: regression,
  Assembly: assembly, assembly: assembly,
  Express: (text, i) => !/American\s$/.test(text.slice(0, i)),
};

/** Every known skill a text names, in the order they first appear. */
export function findSkills(text: string): Skill[] {
  let found = known.get(text);
  if (!found) { found = search(text); if (known.size > 5000) known.clear(); known.set(text, found); }
  return [...found];
}
/** The same few lines are asked about over and over. */
const known = new Map<string, Skill[]>();
function search(text: string): Skill[] {
  // "Word/Excel/PowerPoint": names right after a slash are skipped (paths, "a/b"), so read
  // a slash list again with commas in its place. Names that hold a slash (CI/CD) are kept.
  if (/[\p{L}]\/[\p{L}]/u.test(text)) {
    const split = text.replace(/(?<=[\p{L}\d+#])\/(?=[\p{L}])/gu, ', ');
    const seen = new Map(scan(text).map((s) => [s.name, s]));
    for (const s of scan(split)) if (!seen.has(s.name)) seen.set(s.name, s);
    return [...seen.values()];
  }
  return scan(text);
}
function scan(text: string): Skill[] {
  const low = text.toLowerCase(), at = new Map<string, { skill: Skill; i: number }>();
  for (const { skill, re, starts: first } of ALL) {
    if (!first.some((f) => low.includes(f))) continue;
    for (const m of text.matchAll(re)) {
      if (GUARD[m[0]]?.(text, m.index) === false) continue;
      if (EXACT.has(m[0]) && !inList(text, m.index, m[0].length)) continue;
      const seen = at.get(skill.name);
      if (!seen || m.index < seen.i) at.set(skill.name, { skill, i: m.index });
      break;
    }
  }
  return [...at.values()].sort((a, b) => a.i - b.i).map((x) => x.skill);
}
/** "C", "R" and "Go" on their own are too easy to misread, so they need company: "C, Python", "in Go", "R and SQL". */
function inList(text: string, i: number, length: number): boolean {
  const before = text.slice(Math.max(0, i - 14), i), after = text.slice(i + length, i + length + 14);
  return /[,/:;(]\s*$|\b(in|with|using|and|or)\s$/.test(before) && /^\s*($|[,/;).]|and\b|or\b|to\b|for\b|on\b|code|program)/.test(after) || (/^\s*[,/]/.test(after) && /(^|[\s:,(])$/.test(before));
}
/** Saying the precise thing instead of the broad one loses nothing. */
const COVERS: Record<string, RegExp> = {
  'machine learning': /^(deep learning|computer vision|natural language processing|reinforcement learning|gradient boosting|random forest|regression|XGBoost|PyTorch|TensorFlow|Keras|scikit-learn)$/,
  CAD: /^(SolidWorks|AutoCAD|CATIA|Creo|Siemens NX|Fusion 360|Inventor|Onshape)$/, FEA: /^(Ansys|Abaqus|Nastran|HyperMesh|COMSOL)$/, CFD: /^(STAR-CCM\+|OpenFOAM|Ansys)$/,
  SQL: /^(PostgreSQL|MySQL|SQLite|BigQuery|Snowflake)$/, 'PCB design': /^(Altium|KiCad|EAGLE|OrCAD)$/, microcontrollers: /^(STM32|ESP32|Arduino)$/, 'data visualization': /^(Tableau|Power BI|Looker|Matplotlib|seaborn)$/,
  valuation: /^(DCF|LBO|comparable companies)$/, 'financial modeling': /^(DCF|LBO)$/,
  'Microsoft Office': /^(Excel|Word|PowerPoint|Outlook|Visio|VBA)$/, GIS: /^(ArcGIS|QGIS)$/, chromatography: /^(HPLC|GC-MS)$/,
};
/** True by definition: nobody uses pandas without Python. Only for things that cannot be otherwise. */
const MEANS: Record<string, string[]> = {
  pandas: ['Python'], NumPy: ['Python'], 'scikit-learn': ['Python', 'machine learning'], PyTorch: ['Python', 'machine learning'], Keras: ['Python', 'machine learning'], Django: ['Python'], Flask: ['Python'], FastAPI: ['Python'], pytest: ['Python', 'unit tests', 'automated testing'], Jest: ['JavaScript', 'unit tests', 'automated testing'], Selenium: ['automated testing'], 'unit tests': ['automated testing'], Matplotlib: ['Python'], seaborn: ['Python'],
  XGBoost: ['machine learning'], TensorFlow: ['machine learning'], 'gradient boosting': ['machine learning'], 'random forest': ['machine learning'], 'deep learning': ['machine learning'],
  React: ['JavaScript'], 'Next.js': ['React', 'JavaScript'], Vue: ['JavaScript'], Angular: ['TypeScript'], 'Node.js': ['JavaScript'], Express: ['Node.js', 'JavaScript'], TypeScript: ['JavaScript'], 'Spring Boot': ['Java'], 'Ruby on Rails': ['Ruby'],
  PostgreSQL: ['SQL'], MySQL: ['SQL'], SQLite: ['SQL'], BigQuery: ['SQL'], STM32: ['microcontrollers'], ESP32: ['microcontrollers'], Arduino: ['microcontrollers'], 'ROS 2': ['ROS'], 'GitHub Actions': ['CI/CD'],
  ArcGIS: ['GIS'], QGIS: ['GIS'], 'Civil 3D': ['AutoCAD', 'CAD'], VBA: ['Excel'], HPLC: ['chromatography'], 'GC-MS': ['chromatography'],
  SolidWorks: ['CAD'], CATIA: ['CAD'], Creo: ['CAD'], 'Siemens NX': ['CAD'], 'Fusion 360': ['CAD'], Inventor: ['CAD'], Onshape: ['CAD'], AutoCAD: ['CAD'], Abaqus: ['FEA'], Nastran: ['FEA'], OpenFOAM: ['CFD'], 'STAR-CCM+': ['CFD'], XFLR5: ['aerodynamics'], XFOIL: ['aerodynamics'], DCF: ['valuation'], 'comparable companies': ['valuation'], LBO: ['valuation', 'financial modeling'], KiCad: ['PCB design'], Altium: ['PCB design'],
};
/** The names given, and what they can't be without. */
export const withMeant = (names: Iterable<string>): Set<string> => { const out = new Set(names); for (const n of [...out]) for (const m of MEANS[n] ?? []) out.add(m); return out; };
export const covered = (broad: string, names: readonly string[]): boolean => names.some((n) => COVERS[broad]?.test(n));
const byName = new Map(ALL.map((a) => [a.skill.name.toLowerCase(), a.skill]));
export const knownSkill = (name: string): Skill | undefined => byName.get(name.toLowerCase());
