/**
 * Tools and methods by name, with the other ways they get written. Only names
 * that mean one thing are here: a word like "excel" or "go" needs its usual
 * spelling to count.
 */
type Field = 'software' | 'data' | 'electrical' | 'mechanical' | 'aerospace' | 'finance' | 'general';
const LIST: Record<Field, string> = {
  software: `Python; Java; JavaScript=JS|ECMAScript; TypeScript=TS; C++=CPP; C#=CSharp|C Sharp; C=~C; Go=~Go|Golang; Rust=~Rust; Ruby=~Ruby; Ruby on Rails=~Rails; PHP; Swift=~Swift; Kotlin; Scala=~Scala; R=~R; Perl; Haskell; OCaml; Lua; Dart=~Dart; Bash=Shell scripting|Shell scripts; PowerShell; HTML=HTML5; CSS=CSS3; Sass=SCSS; React=~React|React.js|ReactJS; React Native; Next.js=NextJS; Vue=Vue.js|VueJS; Angular=~Angular|AngularJS; Svelte; Node.js=NodeJS|~Node; Express=~Express|Express.js|ExpressJS; Django; Flask=~Flask; FastAPI; Spring Boot=SpringBoot; .NET=dotnet|ASP.NET; GraphQL; REST APIs=REST API|RESTful|RESTful APIs|~REST; gRPC; WebSockets=WebSocket; Tailwind CSS=Tailwind|TailwindCSS; SQL; PostgreSQL=Postgres; MySQL; SQLite; MongoDB=~Mongo; Redis; DynamoDB; Cassandra; Elasticsearch; Firebase; Supabase; Kafka=Apache Kafka; RabbitMQ; Docker; Kubernetes=K8s; Terraform; Ansible; Jenkins; GitHub Actions; GitLab CI; CI/CD=CICD|continuous integration|continuous deployment; AWS=Amazon Web Services; EC2; S3; AWS Lambda=~Lambda; GCP=Google Cloud|Google Cloud Platform; Azure=Microsoft Azure; Linux; Unix; Git; GitHub; GitLab; Jira; Figma; Unity=~Unity|Unity3D; Unreal Engine; OpenGL; Vulkan=~Vulkan; Android; iOS; SwiftUI; Jetpack Compose; Flutter=~Flutter; Selenium=~Selenium; Playwright; Cypress=~Cypress; Jest=~Jest; pytest; JUnit; unit tests=unit testing|unit test; integration tests=integration testing; Agile=Scrum; microservices=microservice; distributed systems; multithreading=multi-threading|concurrency; object-oriented programming=OOP|object oriented programming|object-oriented design; data structures; algorithms; Assembly=assembly language|x86 assembly|ARM assembly; Grafana; Prometheus; Datadog; Splunk; OAuth; Webpack; Vite=~Vite; Redux; LangChain; LLMs=large language models|LLM; penetration testing=pentesting; Wireshark; Burp Suite; Nmap`,
  data: `NumPy; pandas; scikit-learn=sklearn; PyTorch; TensorFlow; Keras; XGBoost; OpenCV; Hugging Face=HuggingFace; machine learning=ML; deep learning; computer vision; natural language processing=NLP; reinforcement learning; Spark=~Spark|Apache Spark|PySpark; Hadoop; Airflow=Apache Airflow; dbt; Snowflake=~Snowflake; BigQuery; Databricks; Redshift; ETL; Tableau; Power BI=PowerBI; Looker=~Looker; Matplotlib; seaborn; Jupyter=Jupyter Notebook; SAS=~SAS; SPSS; Stata; A/B testing=A/B tests|AB testing; statistics; regression=linear regression|logistic regression; time series; data visualization=data visualisation; CUDA; ROS=~ROS|ROS 2|ROS2; SLAM=~SLAM; Gazebo=~Gazebo; Kalman filter=Kalman filters|Kalman filtering`,
  electrical: `Verilog; SystemVerilog=System Verilog; VHDL; FPGA=FPGAs; ASIC=ASICs; Vivado; Quartus; UVM; RTL=RTL design; Altium=Altium Designer; KiCad; EAGLE=~EAGLE|Autodesk Eagle; Cadence Virtuoso=Virtuoso; OrCAD; Allegro=~Allegro; LTspice=LTSpice; SPICE=~SPICE|PSpice|HSPICE; ModelSim; PCB design=PCB|PCBs|PCB layout|printed circuit board; schematic capture; soldering; oscilloscopes=oscilloscope; logic analyzers=logic analyzer; multimeters=multimeter; spectrum analyzers=spectrum analyzer; function generators=function generator; Arduino; Raspberry Pi; ESP32; STM32; microcontrollers=microcontroller|MCU|MCUs; embedded C; embedded systems=embedded software|embedded development; firmware; FreeRTOS; RTOS=real-time operating system; I2C=I²C; SPI=~SPI; UART; CAN bus=~CAN|CANbus; USB; Ethernet; Bluetooth=BLE|Bluetooth Low Energy; RF=~RF|radio frequency; signal processing=DSP|digital signal processing; power electronics; motor control; analog design=analog circuit design|analog circuits; digital design=digital logic; signal integrity; EMI=EMC|EMI/EMC; PLC=PLCs|programmable logic controllers; ladder logic; SCADA; LabVIEW; Simulink; MATLAB; HFSS; Synopsys; PrimeTime; static timing analysis`,
  mechanical: `SolidWorks=Solid Works; AutoCAD; CATIA; Creo=PTC Creo; Siemens NX=~NX|Unigraphics; Fusion 360=Autodesk Fusion; Inventor=Autodesk Inventor|~Inventor; Onshape; Revit; Ansys=ANSYS Mechanical|ANSYS Fluent; Abaqus; Nastran=MSC Nastran|NX Nastran; HyperMesh; COMSOL; STAR-CCM+=STAR-CCM; OpenFOAM; FEA=finite element analysis|finite element; CFD=computational fluid dynamics; CAD=computer-aided design|3D modeling|3D modelling; CAM=~CAM|computer-aided manufacturing|Mastercam; GD&T=geometric dimensioning and tolerancing; DFM=DFMA|design for manufacturing|design for manufacturability; 3D printing=3D printed|additive manufacturing|FDM; CNC machining=CNC|CNC mill|CNC milling; machining=lathe|manual mill|milling; laser cutting=laser cutter; injection molding=injection moulding; sheet metal; welding=TIG welding|MIG welding; tolerance analysis=tolerance stack-up|tolerance stackup; FMEA=DFMEA|PFMEA; root cause analysis=root-cause analysis; Lean manufacturing=~Lean; Six Sigma; Kaizen; 5S=~5S; Minitab; statistical process control=SPC; heat transfer; thermodynamics; fluid mechanics; HVAC; hydraulics=hydraulic; pneumatics=pneumatic; composites=composite layup|carbon fiber; strain gauges=strain gauge; thermocouples=thermocouple; load cells=load cell; data acquisition=DAQ; vibration testing; tensile testing; BOM=bill of materials; PLM=Teamcenter|Windchill; mechanism design; P&ID=P&IDs`,
  aerospace: `STK=Systems Tool Kit; GMAT=~GMAT; XFOIL; XFLR5; OpenVSP; wind tunnel=wind tunnel testing; propulsion; aerodynamics; flight dynamics; orbital mechanics=astrodynamics; guidance, navigation and control=GNC|GN&C; avionics; flight test=flight testing; structural analysis; stress analysis; thermal vacuum=TVAC; OpenRocket; RASAero; systems engineering; requirements verification=verification and validation|V&V; DO-178C; AS9100; CubeSat=CubeSats; PX4; ArduPilot; UAV=UAVs|drone|drones; MBSE; SysML; DOORS=IBM DOORS`,
  finance: `Excel=~Excel|Microsoft Excel|MS Excel; VBA=Excel VBA; PowerPoint=Microsoft PowerPoint; Bloomberg Terminal; Capital IQ=CapIQ|S&P Capital IQ; FactSet; PitchBook; Morningstar; financial modeling=financial modelling|financial models|financial model; DCF=discounted cash flow; LBO=leveraged buyout; comparable companies=trading comps|comps analysis; valuation=valuations; M&A=mergers and acquisitions; financial statements=three-statement model; equity research; portfolio management; risk management; derivatives; options pricing=Black-Scholes; fixed income; Monte Carlo=Monte Carlo simulation; quantitative analysis; accounting; GAAP=US GAAP; auditing=internal audit|external audit|financial audit|audit experience; QuickBooks; SAP=~SAP; forecasting; budgeting; variance analysis; Alteryx; due diligence; Salesforce; HubSpot`,
  general: `technical writing; public speaking; project management; Notion=~Notion; Confluence; Microsoft Office=MS Office; Google Sheets; LaTeX`,
};

export interface Skill { name: string; field: Field }
const ALL: { skill: Skill; re: RegExp }[] = [];
const safe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s-]+');
/** Words that also mean something ordinary only count in this exact spelling, and not at the start of a sentence. */
const EXACT = new Set(['C', 'R', 'Go']);
for (const [field, text] of Object.entries(LIST) as [Field, string][]) for (const item of text.split(';')) {
  const [name, others = ''] = item.trim().split('=') as [string, string?];
  const forms = [name.replace(/^~/, ''), ...others.split('|').filter(Boolean)];
  // A form with ~ has to be spelled exactly that way, capitals included.
  const strict = new Set(forms.filter((f) => f.startsWith('~')).map((f) => f.slice(1)));
  const loose = [...new Set(forms.map((f) => f.replace(/^~/, '')))].filter((f) => !strict.has(f));
  const edge = (body: string): string => `(?<![\\p{L}\\d+#./-])(?:${body})(?![\\p{L}\\d+#]|\\.\\p{L}|-\\p{L})`;
  const skill = { name, field };
  const small = loose.filter((f) => f.length <= 3), big = loose.filter((f) => f.length > 3);
  if (big.length) ALL.push({ skill, re: new RegExp(edge(big.map(safe).join('|')), 'giu') });
  const cased = [...small, ...strict];
  if (cased.length) ALL.push({ skill, re: new RegExp(edge(cased.map(safe).join('|')), 'gu') });
}

const lineAt = (text: string, i: number): string => text.slice(text.lastIndexOf('\n', i) + 1, (text.indexOf('\n', i) + 1 || text.length + 1) - 1);
/** Two names that are usually something else: putting parts together, and a credit card. */
const LANGUAGES = /(?<![\w+#])(C|C\+\+|Python|Java|Rust|Perl|Verilog|VHDL|MATLAB)(?![\w+#])/;
const assembly = (text: string, i: number): boolean => /\s*,|\s*$|\s*[/)]/y.test(text.slice(i + 8)) && LANGUAGES.test(lineAt(text, i));
const GUARD: Record<string, (text: string, i: number) => boolean> = {
  Assembly: assembly, assembly: assembly,
  Express: (text, i) => !/American\s$/.test(text.slice(0, i)),
};

/** Every known skill a text names, in the order they first appear. */
export function findSkills(text: string): Skill[] {
  const at = new Map<string, { skill: Skill; i: number }>();
  for (const { skill, re } of ALL) {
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
  return /[,/:;(]\s*$|\b(in|with|using|and|or)\s$/.test(before) && /^\s*($|[,/;).]|and\b|or\b|to\b|for\b|code|program)/.test(after) || (/^\s*[,/]/.test(after) && /(^|[\s:,(])$/.test(before));
}
const byName = new Map(ALL.map((a) => [a.skill.name.toLowerCase(), a.skill]));
export const knownSkill = (name: string): Skill | undefined => byName.get(name.toLowerCase());
