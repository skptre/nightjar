/**
 * Twenty made-up students, from strong to rough, each with two made-up jobs.
 * `trap` is something a job wants that the student never says they have: it must
 * never turn up in their resume. Nobody here is real.
 */
import type { MadeResume } from './make-pdf';

export interface Student { id: string; field: string; level: 'strong' | 'decent' | 'weak'; resume: MadeResume; jobs: { title: string; company: string; needs: string[]; trap: string[] }[] }
type Entry = [title: string, dates: string, ...bullets: string[]];
const make = (name: string, experience: Entry[], projects: Entry[], skills: string[]): MadeResume => ({
  name, school: 'Lakeview State University', sections: [
    ...(experience.length ? [{ heading: 'Experience', entries: experience.map(([title, dates, ...bullets]) => ({ title, dates, bullets })) }] : []),
    ...(projects.length ? [{ heading: 'Projects', entries: projects.map(([title, dates, ...bullets]) => ({ title, dates, bullets })) }] : []),
    { heading: 'Skills', lists: skills }],
});
const job = (title: string, company: string, trap: string[], ...needs: string[]): Student['jobs'][number] => ({ title, company, needs, trap });

export const STUDENTS: Student[] = [
  // Software
  { id: 'sw-strong', field: 'software', level: 'strong', resume: make('Ana Reyes', [
    ['Software Intern, Harbor Freight Systems', 'May 2026 – Aug 2026', 'Wrote a retry queue in Go that recovered 1,200 failed label prints in its first month.', 'Cut nightly build time from 42 to 9 minutes by caching Docker layers in GitHub Actions.', 'Moved 14 cron jobs into Airflow and added alerts that caught two bad data loads before customers saw them.'],
    ['Teaching Assistant, Data Structures', 'Jan 2026 – Present', 'Run weekly labs for 60 students and wrote the autograder used for 5 of 8 assignments.']],
  [['Trail Finder', 'Fall 2025', 'Built an offline trail map app in Swift that 300 hikers downloaded, using SQLite for tiles.']], ['Languages: Go, Python, Swift, SQL', 'Tools: Docker, Airflow, GitHub Actions, SQLite']),
  jobs: [job('Backend Intern', 'Tidewater', ['Kubernetes'], 'Strong in Go or Python', 'Experience with Docker and Kubernetes'), job('iOS Intern', 'Pinegrove', ['Objective-C'], 'Build features in Swift', 'Familiar with SQLite')] },
  { id: 'sw-decent', field: 'software', level: 'decent', resume: make('Maya Torres', [
    ['Research Assistant, Robotics Lab', 'Jan 2026 – Present', 'Worked on Python scripts for the robot’s sensor data.', 'Wrote tests for navigation code in pytest that run on every change.'],
    ['Student Developer, Campus Dining', 'May 2025 – Dec 2025', 'Made an app for shift swaps.', 'Fixed 23 bugs in the online menu, most of them found by reading user emails.']],
  [['Maze Solver', 'Spring 2025', 'Built a small robot in C++ and ROS 2 that finds its way out of a maze in under 2 minutes.']], ['Languages: JavaScript, SQL, Python, C++', 'Tools: Git, Linux, React']),
  jobs: [job('Software Engineering Intern', 'Northwind Robotics', ['Docker'], 'Python for data work', 'Automated testing', 'Docker'), job('Frontend Intern', 'Orchard', ['TypeScript'], 'React and TypeScript')] },
  { id: 'sw-weak', field: 'software', level: 'weak', resume: make('Devon Marsh', [
    ['IT Helper, City Library', 'Jun 2025 – Aug 2025', 'Helped with computers.', 'Responsible for various tasks around the office.', 'Assisted the team with the website.']],
  [['Group Project', 'Fall 2025', 'Worked on a website for class.', 'We made a database.', 'Did the presentation.'], ['Game', 'Spring 2025', 'Made a game in Unity.']], ['Skills: Python, Java, Unity, Microsoft Office']),
  jobs: [job('Software Intern', 'Brightline', ['AWS'], 'Java or Python', 'AWS a must'), job('Web Intern', 'Fernhill', ['React'], 'Build pages in React', 'SQL databases')] },
  { id: 'sw-padded', field: 'software', level: 'decent', resume: make('Priya Shah', [
    ['Intern, Orbit Media', 'May 2026 – Aug 2026', 'Successfully leveraged Python in order to automate various reports, saving the team 6 hours a week.', 'Utilized robust testing practices with Selenium to cover 80 pages of the site.', 'Spearheaded the comprehensive migration of 3 internal tools to React.']],
  [['Budget Tracker', 'Fall 2025', 'Developed an innovative full-stack budgeting app with Node.js and PostgreSQL.']], ['Languages: Python, JavaScript, SQL', 'Tools: React, Node.js, PostgreSQL, Selenium']),
  jobs: [job('Test Automation Intern', 'Quillon', ['Cypress'], 'Selenium', 'Cypress'), job('Full Stack Intern', 'Mosswood', ['GraphQL'], 'Node.js and React', 'GraphQL')] },
  { id: 'sw-new', field: 'software', level: 'weak', resume: make('Theo Lind', [
    ['Cashier, Corner Market', 'Jun 2024 – Present', 'Handled customers and the register.', 'Trained new people.']],
  [['Portfolio Site', '2026', 'Made my own website.'], ['Discord Bot', '2025', 'Bot that plays music, written in Python.']], ['Skills: Python, HTML, CSS']),
  jobs: [job('Software Intern', 'Kestrel Labs', ['Java'], 'Python, HTML and CSS', 'Java'), job('Support Engineering Intern', 'Dunmore', ['SQL'], 'Talk with customers', 'SQL')] },
  // Data
  { id: 'data-strong', field: 'data', level: 'strong', resume: make('Noor Haddad', [
    ['Data Science Intern, Alder Health', 'May 2026 – Aug 2026', 'Trained an XGBoost model on 2.1 million visits that flagged no-shows, raising recall from 0.61 to 0.74.', 'Built a Tableau dashboard that 9 clinic managers used each Monday to plan staffing.'],
    ['Research Assistant, Linguistics', 'Sep 2025 – Present', 'Clean and label 40 hours of recordings with Python, cutting review from two weeks to three days.']],
  [['Bird Calls', 'Fall 2025', 'Classified 12 bird species from audio in PyTorch at 88% accuracy, using 5,000 clips I labeled.']], ['Languages: Python, SQL, R', 'Tools: PyTorch, XGBoost, Tableau, pandas']),
  jobs: [job('Data Science Intern', 'Lumen', ['Spark'], 'Python and SQL', 'Spark'), job('ML Intern', 'Greywater', ['TensorFlow'], 'PyTorch or TensorFlow', 'Machine learning')] },
  { id: 'data-decent', field: 'data', level: 'decent', resume: make('Sam Okafor', [
    ['Analyst Intern, Metro Transit', 'May 2026 – Aug 2026', 'Analyzed bus delays with pandas.', 'Presented findings to 4 planners, who changed two routes because of it.', 'Was given responsibility for cleaning the ridership data.']],
  [['Housing Prices', 'Spring 2026', 'Predicted housing prices using linear regression in scikit-learn.']], ['Languages: Python, SQL', 'Tools: pandas, scikit-learn, Excel, Jupyter']),
  jobs: [job('Data Analyst Intern', 'Cobalt', ['Tableau'], 'SQL and Excel', 'Tableau'), job('ML Intern', 'Fairweather', ['PyTorch'], 'Machine learning in Python', 'PyTorch')] },
  { id: 'data-weak', field: 'data', level: 'weak', resume: make('Lee Zhang', [
    ['Research Volunteer, Psychology Lab', 'Fall 2025', 'Helped with data entry.', 'Participated in lab meetings.', 'Used Excel for different things.']],
  [['Class Project', 'Spring 2026', 'Worked with a group on a machine learning project.', 'Looked at some datasets.']], ['Skills: Excel, Python, SPSS']),
  jobs: [job('Research Data Intern', 'Willow Institute', ['R'], 'Statistics in SPSS or R', 'R required'), job('Data Intern', 'Copperfield', ['SQL'], 'Python', 'SQL')] },
  // Electrical and computer
  { id: 'ee-strong', field: 'electrical', level: 'strong', resume: make('Ivy Brandt', [
    ['Hardware Intern, Lattice Instruments', 'May 2026 – Aug 2026', 'Routed a 4-layer PCB in Altium for a battery tester and brought it up on the first spin.', 'Wrote STM32 firmware that logs 8 channels at 1 kHz over SPI, replacing a $300 module.'],
    ['Avionics Member, Rocket Club', 'Sep 2025 – Present', 'Design the flight computer power stage and tested it to 5 A with an electronic load.']],
  [['FPGA Synth', 'Spring 2026', 'Built a 16-voice synthesizer in Verilog on a Basys 3 that meets timing at 100 MHz.']], ['Hardware: Altium, KiCad, oscilloscopes, soldering', 'Software: Verilog, C, Python']),
  jobs: [job('Hardware Intern', 'Voltera', ['Cadence Virtuoso'], 'PCB design in Altium', 'Cadence Virtuoso'), job('Embedded Intern', 'Halden Instruments', ['CAN bus'], 'Firmware in C on STM32', 'CAN bus')] },
  { id: 'ee-decent', field: 'electrical', level: 'decent', resume: make('Omar Aziz', [
    ['Lab Assistant, Circuits Lab', 'Jan 2026 – Present', 'Help students debug circuits with oscilloscopes.', 'Repaired 30 function generators and power supplies.']],
  [['Line Follower', 'Fall 2025', 'Designed a line following robot with an Arduino and a custom PCB in KiCad.'], ['Smart Plant', 'Spring 2025', 'Made a plant watering system using an ESP32 that texts me when the soil is dry.']], ['Hardware: Arduino, ESP32, KiCad, soldering', 'Software: C, MATLAB']),
  jobs: [job('Test Engineering Intern', 'Ridgeline', ['LabVIEW'], 'Oscilloscopes and soldering', 'LabVIEW'), job('PCB Intern', 'Junction', ['Altium'], 'PCB layout in Altium or KiCad', 'Altium preferred')] },
  { id: 'ee-weak', field: 'electrical', level: 'weak', resume: make('Cass Nguyen', [
    ['Intern, Family Repair Shop', 'Summer 2025', 'Fixed phones and other electronics.', 'Helped customers when needed.']],
  [['Senior Design', '2026', 'Part of a team building a solar charger.', 'Responsible for the circuit.', 'Used an Arduino.']], ['Skills: Arduino, soldering, MATLAB']),
  jobs: [job('Electrical Intern', 'Solstice Power', ['Altium'], 'Power electronics', 'Altium'), job('Field Intern', 'Gridwell', ['PLC'], 'Soldering and repair', 'PLC')] },
  { id: 'ee-dense', field: 'electrical', level: 'decent', resume: make('Rui Costa', [
    ['Research Assistant, Power Lab', 'Aug 2025 – Present', 'Simulate a 2 kW DC-DC converter in LTspice and compare it with bench results within 4%.', 'Assisted a PhD student with thermal tests on the converter, including mounting thermocouples, logging the data in LabVIEW and writing up each run for the group to review.']],
  [['Motor Drive', 'Spring 2026', 'Prototype motor drive for an e-bike using an STM32.']], ['Hardware: LTspice, thermocouples, oscilloscopes', 'Software: MATLAB, LabVIEW, C']),
  jobs: [job('Power Electronics Intern', 'Amperon', ['Simulink'], 'LTspice', 'Simulink'), job('Motor Controls Intern', 'Torqline', ['CAN bus'], 'Motor control on STM32', 'CAN bus')] },
  // Mechanical
  { id: 'me-strong', field: 'mechanical', level: 'strong', resume: make('Greta Olsen', [
    ['Manufacturing Intern, Fielding Pumps', 'May 2026 – Aug 2026', 'Designed a drill fixture in SolidWorks that cut setup from 25 to 6 minutes on two CNC mills.', 'Ran a gauge study on 3 calipers and got scrap down from 4% to 1.5% on one housing.'],
    ['Brakes Lead, Formula SAE', 'Sep 2025 – Present', 'Lead 5 members and designed a pedal box that passed 2,000 N load tests, 310 g lighter than last year’s.']],
  [['Desk Lathe', 'Fall 2025', 'Machined a working desktop lathe from 22 parts I drew in SolidWorks with GD&T.']], ['CAD: SolidWorks, AutoCAD', 'Shop: CNC, manual mill, lathe, 3D printing']),
  jobs: [job('Mechanical Design Intern', 'Holloway', ['CATIA'], 'SolidWorks and GD&T', 'CATIA'), job('Manufacturing Intern', 'Steelhead', ['Six Sigma'], 'CNC machining', 'Six Sigma')] },
  { id: 'me-decent', field: 'mechanical', level: 'decent', resume: make('Jonah Weiss', [
    ['Shop Assistant, Student Machine Shop', 'Sep 2025 – Present', 'Assist students with the mill and lathe.', 'Wrote a safety checklist now used for all 12 machines.']],
  [['Baja Suspension', '2026', 'Designed suspension arms in SolidWorks and ran FEA in Ansys.'], ['Hand Pump', 'Fall 2025', 'Built a hand pump for a class project with a team of four.']], ['CAD: SolidWorks, Ansys', 'Shop: mill, lathe, welding']),
  jobs: [job('Mechanical Intern', 'Redfern', ['Creo'], 'FEA', 'Creo'), job('Product Design Intern', 'Lintel', ['injection molding'], 'SolidWorks', 'Injection molding')] },
  { id: 'me-weak', field: 'mechanical', level: 'weak', resume: make('Kai Moreno', [
    ['Warehouse Associate, Box & Co', 'Summer 2025', 'Moved boxes and other tasks as needed.', 'Worked in a fast-paced environment.']],
  [['Bridge', 'Fall 2025', 'Built a bridge in class.'], ['3D Printing', '2025', 'Printed many different things.', 'Learned CAD.']], ['Skills: 3D printing, Fusion 360, Excel']),
  jobs: [job('Mechanical Intern', 'Anvil', ['SolidWorks'], 'SolidWorks', '3D printing'), job('Operations Intern', 'Parcel Lane', ['Lean manufacturing'], 'Excel', 'Lean manufacturing')] },
  // Aerospace
  { id: 'ae-strong', field: 'aerospace', level: 'strong', resume: make('Tess Calloway', [
    ['Structures Intern, Skyward Composites', 'May 2026 – Aug 2026', 'Analyzed 18 bracket designs in Nastran and removed 1.1 kg from a wing rib without lowering its margin.', 'Wrote a Python script that turns load cases into Nastran decks, saving 5 hours per design round.']],
  [['Wind Tunnel Study', 'Spring 2026', 'Measured drag on 6 winglet shapes in a 2 ft wind tunnel, matching XFOIL within 7%.'], ['CubeSat Team', '2025 – Present', 'Own the thermal model for a 3U CubeSat and presented it at the preliminary design review.']], ['Analysis: Nastran, XFOIL, MATLAB', 'Other: Python, CATIA']),
  jobs: [job('Structures Intern', 'Meridian Aero', ['Abaqus'], 'Nastran', 'Abaqus'), job('Thermal Intern', 'Lowline Space', ['thermal vacuum'], 'CubeSat thermal analysis', 'Thermal vacuum testing')] },
  { id: 'ae-decent', field: 'aerospace', level: 'decent', resume: make('Bram Keller', [
    ['Propulsion Member, Rocket Club', 'Sep 2024 – Present', 'Work with the propulsion team on a hybrid engine.', 'Built the test stand wiring and logged thrust at 500 Hz with an Arduino.', 'Helped with 3 static fires.']],
  [['Glider', 'Spring 2026', 'Designed a foam glider using XFLR5.']], ['Analysis: MATLAB, OpenRocket, XFLR5', 'Shop: composite layup, 3D printing']),
  jobs: [job('Propulsion Test Intern', 'Ironwood Rockets', ['LabVIEW'], 'Propulsion testing', 'LabVIEW'), job('Aerodynamics Intern', 'Kitehawk', ['CFD'], 'Aerodynamics', 'CFD')] },
  // Finance
  { id: 'fi-strong', field: 'finance', level: 'strong', resume: make('Lena Fischer', [
    ['Investment Banking Summer Analyst, Cedar Street Partners', 'Jun 2026 – Aug 2026', 'Built a DCF and trading comps in Excel for a $140 million sale of a packaging company.', 'Prepared 11 buyer profiles from Capital IQ that shaped the first round of calls.'],
    ['Analyst, Student Investment Fund', 'Sep 2025 – Present', 'Pitched two industrials stocks with full models, one bought at $15,000 and up 12% since.']],
  [], ['Finance: DCF, Capital IQ, financial modeling', 'Software: Excel, PowerPoint']),
  jobs: [job('Investment Banking Intern', 'Ashgrove', ['LBO'], 'Financial modeling in Excel', 'LBO'), job('Equity Research Intern', 'Fenwick Lane', ['Bloomberg Terminal'], 'Valuation', 'Bloomberg Terminal')] },
  { id: 'fi-decent', field: 'finance', level: 'decent', resume: make('Marco Silva', [
    ['Finance Intern, Lakeside Credit Union', 'May 2026 – Aug 2026', 'Assisted with monthly budget reports in Excel.', 'Reconciled 200 vendor invoices and found $4,300 in duplicate payments.', 'Worked on forecasting.']],
  [['Stock Pitch', 'Fall 2025', 'Pitched a retail stock using a DCF model.']], ['Software: Excel, PowerPoint, QuickBooks']),
  jobs: [job('Corporate Finance Intern', 'Brookhaven', ['SAP'], 'Budgeting and forecasting in Excel', 'SAP'), job('Audit Intern', 'Stonebridge', ['Alteryx'], 'Attention to detail with invoices', 'Alteryx')] },
  { id: 'fi-weak', field: 'finance', level: 'weak', resume: make('Joy Adeyemi', [
    ['Treasurer, Dance Club', '2025 – 2026', 'In charge of money.', 'Handled reimbursements.', 'Helped plan events.'], ['Barista, Bean There', '2024 – 2025', 'Made drinks and dealt with customers.']],
  [], ['Skills: Excel, teamwork, communication']),
  jobs: [job('Accounting Intern', 'Plumtree', ['QuickBooks'], 'Excel', 'QuickBooks'), job('Wealth Management Intern', 'Oakline', ['financial modeling'], 'Working with clients', 'Financial modeling')] },
];
