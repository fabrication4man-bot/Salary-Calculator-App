/* Gulf Payroll Engine — calculation core. UI and local-storage schemas are intentionally untouched. */
(function(root){
  'use strict';
  const VERSION='1.0.0';
  // Statutory sick-pay bands for the six GCC countries supported by this app.
  // These are base-law estimates; contract, sector, medical proof and later amendments may differ.
  function sickTierFraction(index,country){
    const bands={
      KWD:[[15,1],[10,.75],[10,.50],[10,.25],[30,0]],
      SAR:[[30,1],[60,.75],[30,0]],
      AED:[[15,1],[30,.50],[45,0]],
      QAR:[[14,1],[28,.50]],
      BHD:[[15,1],[20,.50],[20,0]],
      OMR:[[21,1],[14,.75],[35,.50],[112,.35]]
    };
    let remaining=Math.max(1,Math.floor(Number(index)||1));
    for(const [days,fraction] of (bands[country]||[])){
      if(remaining<=days)return fraction;
      remaining-=days;
    }
    return 0;
  }
  function runSickLeaveTests(){
    const cases=[
      ['Kuwait day 15 full',15,'KWD',1],['Kuwait day 16 75%',16,'KWD',.75],
      ['Kuwait day 26 50%',26,'KWD',.5],['Kuwait day 36 25%',36,'KWD',.25],['Kuwait day 46 unpaid',46,'KWD',0],
      ['Saudi day 30 full',30,'SAR',1],['Saudi day 31 75%',31,'SAR',.75],['Saudi day 91 unpaid',91,'SAR',0],
      ['UAE day 15 full',15,'AED',1],['UAE day 16 half',16,'AED',.5],['UAE day 46 unpaid',46,'AED',0],
      ['Qatar day 14 full',14,'QAR',1],['Qatar day 15 half',15,'QAR',.5],['Qatar day 43 unpaid',43,'QAR',0],
      ['Bahrain day 15 full',15,'BHD',1],['Bahrain day 16 half',16,'BHD',.5],['Bahrain day 36 unpaid',36,'BHD',0],
      ['Oman day 21 full',21,'OMR',1],['Oman day 22 75%',22,'OMR',.75],['Oman day 36 half',36,'OMR',.5],['Oman day 71 35%',71,'OMR',.35],['Oman day 183 unpaid',183,'OMR',0]
    ];
    const tests=cases.map(([name,index,country,expected])=>{const actual=sickTierFraction(index,country);return {name,passed:actual===expected,actual,expected};});
    tests.push({name:'Unsupported currency returns unpaid / unsupported band',passed:sickTierFraction(1,'USD')===0,actual:sickTierFraction(1,'USD'),expected:0});
    return {passed:tests.every(t=>t.passed),tests};
  }
  function calculateMonth(input){
    const cfg=input.cfg||{}, db=input.db||{}, year=Number(input.year), month=Number(input.month);
    if(!Number.isInteger(year)||year<1900||year>9999||!Number.isInteger(month)||month<0||month>11){
      return {version:VERSION,error:true,errorCode:'invalid-period',year,month,totalDays:0,currency:(cfg.currency||'KWD'),hasEntries:false,net:0,rows:[]};
    }
    const totalDays=new Date(year,month+1,0).getDate();
    const basic=Math.max(0,Number(cfg.basic)||0), allowance=Math.max(0,Number(cfg.allow)||0);
    const currency=cfg.currency||'KWD', dailyRate=basic/26, hourlyRate=dailyRate/8;
    let presentDays=0,absentDays=0,fridayDays=0,sickDays=0,holidayDays=0;
    let normalOT=0,fridayOT=0,holidayOT=0,sickDeduction=0,sickEarned=0,sickPaidDayEquivalent=0,hasEntries=false;
    const rows=[];
    for(let day=1;day<=totalDays;day++){
      const key=year+'-'+(month+1)+'-'+day;
      const storedRecord=db[key];
      const record=storedRecord&&typeof storedRecord==='object'&&!Array.isArray(storedRecord)?storedRecord:{status:(input.defaultStatus?input.defaultStatus(year,month,day):'none'),hours:0};
      const status=typeof record.status==='string'?record.status:'none';
      const rawHours=Number(record.hours||0), hours=Number.isFinite(rawHours)?Math.max(0,rawHours):0;
      if(status!=='none')hasEntries=true;
      if(status==='present'){presentDays++;normalOT+=hours;}
      else if(status==='absent')absentDays++;
      else if(status==='friday'){fridayDays++;fridayOT+=hours;}
      else if(status==='holiday'){holidayDays++;holidayOT+=hours;}
      else if(status==='sick'){
        sickDays++;
        const fraction=typeof input.getSickFractionForKey==='function'?input.getSickFractionForKey(key):0;
        const sickDaily=dailyRate+(currency==='QAR'?0:allowance/26);
        const paidFraction=Math.max(0,Math.min(1,Number(fraction)||0));
        sickDeduction+=sickDaily*(1-paidFraction);
        sickEarned+=sickDaily*paidFraction;
        sickPaidDayEquivalent+=paidFraction;
      }
      const labels={present:'Present',absent:'Absent',friday:'Friday Duty',holiday:'Holiday Duty',sick:'Sick Leave',none:'Blank / Not Marked'};
      rows.push({day,status:labels[status]||status,hours:hours>0?hours+' h':'—'});
    }
    const roundMoney=value=>Math.round((Number(value)+Number.EPSILON)*1000)/1000;
    const normalOTPay=roundMoney(normalOT*hourlyRate*1.25);
    const fridayOTPay=roundMoney(fridayOT*hourlyRate*1.5);
    const holidayOTPay=roundMoney(holidayOT*hourlyRate*2);
    // Monthly basic/allowance pay is capped at 26 paid-day equivalents.
    // Present, paid sick leave and holiday duty count toward that cap.
    // Friday is separate overtime and never counts as a normal paid day.
    const dutyDays=presentDays+holidayDays;
    const paidDayEquivalent=dutyDays+sickPaidDayEquivalent;
    const paidBasicDays=Math.min(26,paidDayEquivalent);
    const earnedAllowance=roundMoney(allowance/26*paidBasicDays);
    const roundedBasicPay=roundMoney(paidBasicDays*dailyRate);
    // Absence is deducted from basic pay even when the month has a 27th working day.
    // OT remains calculated from the full monthly basic salary and every recorded OT hour.
    const absentDeduction=roundMoney(absentDays*dailyRate);
    const roundedSickDeduction=roundMoney(sickDeduction);
    // Net is the sum of the same 3-decimal amounts displayed in the breakdown.
    const net=hasEntries?roundMoney(Math.max(0,roundedBasicPay+earnedAllowance+normalOTPay+fridayOTPay+holidayOTPay-absentDeduction-roundedSickDeduction)):0;
    return {version:VERSION,year,month,totalDays,currency,dailyRate,hourlyRate,presentDays,absentDays,fridayDays,sickDays,holidayDays,normalOT,fridayOT,holidayOT,normalOTPay,fridayOTPay,holidayOTPay,sickDeduction:roundedSickDeduction,sickEarned,sickPaidDayEquivalent,paidDayEquivalent,paidBasicDays,roundedBasicPay,earnedAllowance,dutyDays,absentDeduction,hasEntries,net,rows};
  }
  function runSelfTests(){
    const cfg={basic:260,allow:0,currency:'KWD'};
    const check=(name,db,expected)=>{const r=calculateMonth({cfg,db,year:2026,month:0,getSickFractionForKey:()=>1});return {name,passed:Math.abs(r.net-expected)<1e-9,actual:r.net,expected};};
    const tests=[
      check('one present day',{ '2026-1-1':{status:'present',hours:0}},10),
      check('one normal OT hour',{ '2026-1-1':{status:'present',hours:1}},11.563),
      check('one Friday OT hour',{ '2026-1-1':{status:'friday',hours:1}},1.875),
      check('one holiday OT hour',{ '2026-1-1':{status:'holiday',hours:1}},12.500),
      check('26 present plus one fully paid sick day stays at 26 days',{...Object.fromEntries(Array.from({length:26},(_,i)=>['2026-1-'+(i+1),{status:'present',hours:0}])), '2026-1-27':{status:'sick',hours:0}},260),
      check('25 present plus one fully paid sick day pays 26 days',{...Object.fromEntries(Array.from({length:25},(_,i)=>['2026-1-'+(i+1),{status:'present',hours:0}])), '2026-1-26':{status:'sick',hours:0}},260),
      check('25 present plus one absent and one fully paid sick day deducts one basic day',{...Object.fromEntries(Array.from({length:25},(_,i)=>['2026-1-'+(i+1),{status:'present',hours:0}])), '2026-1-26':{status:'absent',hours:0}, '2026-1-27':{status:'sick',hours:0}},250),
      check('27 present days capped at 26 while all 27 OT hours are paid',{...Object.fromEntries(Array.from({length:27},(_,i)=>['2026-1-'+(i+1),{status:'present',hours:1}]))},302.188)
    ];
    tests.push(check('rounded displayed payroll components sum to net',{
      ...Object.fromEntries(Array.from({length:26},(_,i)=>['2026-1-'+(i+1),{status:'present',hours:0}])),
      '2026-1-27':{status:'present',hours:38},
      '2026-1-28':{status:'friday',hours:30}
    },375.625),
      (()=>{const r=calculateMonth({cfg,db:{'2026-1-1':null},year:2026,month:0});return {name:'null attendance record is safely treated as blank',passed:r.error!==true&&r.hasEntries===false&&r.net===0,actual:{error:r.error,hasEntries:r.hasEntries,net:r.net},expected:{error:false,hasEntries:false,net:0}};})(),
      (()=>{const r=calculateMonth({cfg,db:{},year:2026,month:12});return {name:'invalid month returns structured error',passed:r.error===true&&r.errorCode==='invalid-period'&&r.totalDays===0,actual:{error:r.error,errorCode:r.errorCode,totalDays:r.totalDays},expected:{error:true,errorCode:'invalid-period',totalDays:0}};})(),
      (()=>{const r=calculateMonth({cfg,db:{},year:NaN,month:0});return {name:'invalid year returns structured error',passed:r.error===true&&r.errorCode==='invalid-period',actual:{error:r.error,errorCode:r.errorCode},expected:{error:true,errorCode:'invalid-period'}};})());
    return {passed:tests.every(t=>t.passed),tests};
  }

  function parseISODate(value){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(String(value||'')))return null;
    const [y,m,d]=value.split('-').map(Number),dt=new Date(Date.UTC(y,m-1,d));
    return dt.getUTCFullYear()===y&&dt.getUTCMonth()===m-1&&dt.getUTCDate()===d?dt:null;
  }
  function addServiceYear(date){
    const y=date.getUTCFullYear(),m=date.getUTCMonth(),d=date.getUTCDate();
    const next=new Date(Date.UTC(y+1,m,d));
    if(next.getUTCMonth()!==m)next.setUTCDate(0);
    return next;
  }
  function daysBetween(a,b){return Math.max(0,Math.round((b-a)/86400000));}
  function serviceYearsBetween(start,end){
    if(end<=start)return 0;
    let completed=0,cursor=new Date(start);
    while(true){const next=addServiceYear(cursor);if(next<=end){completed++;cursor=next;}else break;}
    const next=addServiceYear(cursor),part=daysBetween(cursor,end)/Math.max(1,daysBetween(cursor,next));
    return completed+part;
  }
  function calculateAnnualLeave(input){
    const country=input.currency||'KWD';
    if(!['KWD','SAR','AED','QAR','OMR','BHD'].includes(country))return {supported:false,eligible:false,accrued:0,available:0,reason:'unsupported-country'};
    const join=parseISODate(input.joiningDate),asOf=parseISODate(input.asOf)||new Date();
    if(!join)return {supported:false,eligible:false,accrued:0,available:0,reason:'joining-date-required'};
    if(asOf<join)return {supported:true,eligible:false,accrued:0,available:0,reason:'joining-date-in-future'};
    const elapsed=daysBetween(join,asOf);
    const months=(asOf.getUTCFullYear()-join.getUTCFullYear())*12+(asOf.getUTCMonth()-join.getUTCMonth())-(asOf.getUTCDate()<join.getUTCDate()?1:0);
    let eligible=true,accrued=0,reason='accruing';
    if(country==='AED'){
      if(months<6){eligible=false;reason='six-month-service-threshold';}
      else if(months<12){accrued=Math.max(0,months*2);reason='two-days-per-month-after-six-months';}
      else{
        let cursor=new Date(join);
        while(cursor<asOf){
          const next=addServiceYear(cursor),end=next<asOf?next:asOf;
          accrued+=daysBetween(cursor,end)/Math.max(1,daysBetween(cursor,next))*30;
          cursor=end;
        }
      }
    }else if(country==='QAR'){
      if(months<12){eligible=false;reason='one-year-service-threshold';}
      else{
        accrued=21; // First annual entitlement becomes due on completion of one continuous year.
        let cursor=addServiceYear(join);
        while(cursor<asOf){
          const next=addServiceYear(cursor),end=next<asOf?next:asOf;
          const serviceYears=(cursor.getUTCFullYear()-join.getUTCFullYear())-(cursor.getUTCMonth()<join.getUTCMonth()|| (cursor.getUTCMonth()===join.getUTCMonth()&&cursor.getUTCDate()<join.getUTCDate())?1:0);
          const rate=serviceYears>=5?28:21;
          accrued+=daysBetween(cursor,end)/Math.max(1,daysBetween(cursor,next))*rate;
          cursor=end;
        }
      }
    }else{
      let cursor=new Date(join);
      if(country==='KWD'&&input.employmentLaw==='oil-sector'){
        if(months<12){eligible=false;reason='one-year-service-threshold-oil-sector';}
        else{
          const monthly=input.oilPayBasis!=='other';
          accrued=monthly?30:21; // First entitlement becomes due on completion of one year.
          cursor=addServiceYear(join);
          while(cursor<asOf){
            const next=addServiceYear(cursor),end=next<asOf?next:asOf;
            const serviceYears=(cursor.getUTCFullYear()-join.getUTCFullYear())-(cursor.getUTCMonth()<join.getUTCMonth()|| (cursor.getUTCMonth()===join.getUTCMonth()&&cursor.getUTCDate()<join.getUTCDate())?1:0);
            const rate=monthly?(serviceYears>=5?40:30):(serviceYears>=5?30:21);
            accrued+=daysBetween(cursor,end)/Math.max(1,daysBetween(cursor,next))*rate;
            cursor=end;
          }
        }
      }else{
        while(cursor<asOf){
          const next=addServiceYear(cursor),end=next<asOf?next:asOf;
          const serviceYears=(cursor.getUTCFullYear()-join.getUTCFullYear())-(cursor.getUTCMonth()<join.getUTCMonth()|| (cursor.getUTCMonth()===join.getUTCMonth()&&cursor.getUTCDate()<join.getUTCDate())?1:0);
          let rate=30;
          if(country==='SAR')rate=serviceYears>=5?30:21;
          accrued+=daysBetween(cursor,end)/Math.max(1,daysBetween(cursor,next))*rate;
          cursor=end;
        }
        if(country==='KWD'&&months<9){eligible=false;reason='nine-month-service-threshold';}
        if(country==='OMR'&&months<6){eligible=false;reason='six-month-service-threshold';}
      }
    }
    accrued=Math.round(accrued*100)/100;
    const available=eligible?accrued:0;
    return {supported:['KWD','SAR','AED','QAR','OMR','BHD'].includes(country),eligible,accrued,available,serviceDays:elapsed,completedMonths:months,reason};
  }
  function runAnnualLeaveTests(){
    const tests=[
      {name:'Kuwait oil monthly before 1 year unavailable',input:{currency:'KWD',employmentLaw:'oil-sector',oilPayBasis:'monthly',joiningDate:'2025-01-01',asOf:'2025-12-31'},expected:0},
      {name:'Kuwait oil monthly at 1 year earns 30 days',input:{currency:'KWD',employmentLaw:'oil-sector',oilPayBasis:'monthly',joiningDate:'2025-01-01',asOf:'2026-01-01'},expected:30},
      {name:'Kuwait oil other wage at 1 year earns 21 days',input:{currency:'KWD',employmentLaw:'oil-sector',oilPayBasis:'other',joiningDate:'2025-01-01',asOf:'2026-01-01'},expected:21},
      {name:'Kuwait oil monthly first five service years accrue 30 days each',input:{currency:'KWD',employmentLaw:'oil-sector',oilPayBasis:'monthly',joiningDate:'2020-01-01',asOf:'2025-01-01'},expected:150},
      {name:'Kuwait oil monthly sixth service year accrues at 40 days',input:{currency:'KWD',employmentLaw:'oil-sector',oilPayBasis:'monthly',joiningDate:'2020-01-01',asOf:'2026-01-01'},expected:190},
      {name:'Kuwait private before 9 months unavailable',input:{currency:'KWD',joiningDate:'2026-01-01',asOf:'2026-09-01'},expected:0},
      {name:'Kuwait private at 9 months becomes eligible with proportional leave',input:{currency:'KWD',joiningDate:'2026-01-01',asOf:'2026-10-01'},expected:22.44},
      {name:'UAE before 6 months unavailable',input:{currency:'AED',joiningDate:'2026-01-01',asOf:'2026-06-30'},expected:0},
      {name:'UAE 8 completed months',input:{currency:'AED',joiningDate:'2026-01-01',asOf:'2026-09-01'},expected:16},
      {name:'Qatar before 1 year unavailable',input:{currency:'QAR',joiningDate:'2025-01-01',asOf:'2025-12-31'},expected:0},
      {name:'Qatar at 1 year eligible',input:{currency:'QAR',joiningDate:'2025-01-01',asOf:'2026-01-01'},expected:21},
      {name:'Oman before 6 months unavailable',input:{currency:'OMR',joiningDate:'2026-01-01',asOf:'2026-06-30'},expected:0},
      {name:'Bahrain proportional first year',input:{currency:'BHD',joiningDate:'2026-01-01',asOf:'2026-07-01'},expected:14.88}
    ].map(t=>{const result=calculateAnnualLeave(t.input);return {name:t.name,passed:result.available===t.expected,actual:result.available,expected:t.expected};});
    return {passed:tests.every(t=>t.passed),tests};
  }

  function calculateEndOfService(input){
    const country=input.currency||'KWD',join=parseISODate(input.joiningDate),end=input.endDate?parseISODate(input.endDate):new Date();
    if(input.endDate&&!end)return {supported:false,amount:0,reason:'invalid-end-date',serviceYears:0};
    const basic=Math.max(0,Number(input.basic)||0),allow=Math.max(0,Number(input.allowance)||0);
    const reason=input.reason||'employer',law=input.employmentLaw||'private-sector';
    if(!join)return {supported:false,amount:0,reason:'joining-date-required',serviceYears:0};
    if(end<join)return {supported:true,amount:0,reason:'end-date-before-joining-date',serviceYears:0};
    const days=daysBetween(join,end),years=serviceYearsBetween(join,end);
    const monthlyWage=basic+allow;
    let wage=basic,raw=0,note='',eligible=true,multiplier=1;
    const tiered=(rate1,limit,rate2,base)=>base*(Math.min(years,limit)*rate1/30+Math.max(0,years-limit)*rate2/30);
    if(country==='KWD'){
      wage=monthlyWage;
      if(law==='oil-sector'){
        raw=tiered(30,5,45,wage);
        if(reason==='resignation'){
          multiplier=years<=2?0:years<5?0.5:years<10?0.75:1;
          note='Kuwait Oil Sector Law No. 28/1969, Article 18; resignation tiers applied.';
        }else note='Kuwait Oil Sector Law No. 28/1969, Article 18; full entitlement assumed for employer termination / fixed-term expiry.';
      }else{
        // Article 51(b): first five years use 15 working days at monthly wage / 26; each later year is one full monthly wage.
        raw=wage*(Math.min(years,5)*15/26+Math.max(0,years-5));
        // Article 51(b): monthly-paid private-sector indemnity is capped at 1.5 years (18 months) of wage.
        raw=Math.min(raw,monthlyWage*18);
        if(reason==='resignation'){
          multiplier=years<3?0:years<5?0.5:years<10?2/3:1;
          note='Kuwait Private Sector Labour Law No. 6/2010, Articles 51–53; resignation reduction assumes an unlimited-term contract.';
        }else note='Kuwait Private Sector Labour Law No. 6/2010, Articles 51–52; monthly-paid worker formula.';
      }
    }else if(country==='SAR'){
      wage=monthlyWage;raw=tiered(15,5,30,wage);
      if(reason==='resignation')multiplier=years<2?0:years<=5?1/3:years<10?2/3:1;
      note='Saudi Labour Law Articles 84–85; last wage assumed to include fixed regular allowances. Variable commissions may need separate treatment.';
    }else if(country==='AED'){
      wage=basic;
      raw=years<1?0:tiered(21,5,30,wage);
      raw=Math.min(raw,wage*24);
      note='UAE Federal Decree-Law No. 33/2021, Article 51; full-time foreign worker; basic wage only; unpaid absence not deducted because records are not linked.';
    }else if(country==='QAR'){
      wage=basic;
      raw=years<1?0:years*21/30*wage;
      note='Qatar Labour Law No. 14/2004, Article 54; minimum 3 weeks of last basic wage per service year after one year.';
    }else if(country==='OMR'){
      wage=basic;
      raw=years*basic;
      note='Oman Labour Law, Royal Decree 53/2023, Article 61; assumes worker is not yet covered by the Social Protection savings system.';
    }else if(country==='BHD'){
      wage=monthlyWage;
      const legacyDays=Math.min(days,daysBetween(join,parseISODate('2024-03-01')||end));
      const legacyEnd=legacyDays===days?end:new Date(join.getTime()+legacyDays*86400000);
      const legacyYears=serviceYearsBetween(join,legacyEnd);
      const legacy=tiered(15,3,30,wage);
      const legacyPart=legacyDays===days?legacy: (wage*(Math.min(legacyYears,3)*0.5+Math.max(0,legacyYears-3)));
      const sioStart=parseISODate('2024-03-01'),sioDays=sioStart&&end>sioStart?daysBetween(join>sioStart?join:sioStart,end):0;
      const sioStartDate=join>sioStart?join:sioStart;
      const sioYears=sioStart&&end>sioStart?serviceYearsBetween(sioStartDate,end):0;
      const serviceAtStart=sioStart&&join<sioStart?serviceYearsBetween(join,sioStart):0;
      const sioPart=wage*(Math.min(sioYears,Math.max(0,3-serviceAtStart))*0.5+Math.max(0,sioYears-Math.max(0,3-serviceAtStart)));
      raw=legacyPart+sioPart;
      note='Bahrain estimate: pre-1 Mar 2024 employer indemnity plus post-1 Mar 2024 SIO-funded benefit. Actual SIO balance depends on registered wages and contributions paid.';
    }else return {supported:false,amount:0,reason:'unsupported-country',serviceYears:years};
    const amount=Math.max(0,raw*multiplier);
    return {supported:true,eligible,amount:Math.round(amount*1000)/1000,rawAmount:Math.round(raw*1000)/1000,serviceYears:Math.round(years*10000)/10000,wageBasis:wage,multiplier,note,reason:reason};
  }
  function runEndOfServiceTests(){
    const run=(name,input,expected,check)=>{const actual=calculateEndOfService(input);return {name,passed:check?check(actual):Math.abs(actual.amount-expected)<0.000001,actual:actual.amount,expected,reason:actual.reason};};
    const tests=[
      run('Kuwait private 1 year employer termination', {currency:'KWD',joiningDate:'2025-01-01',endDate:'2026-01-01',basic:260,allowance:0,reason:'employer'},150),
      run('Kuwait private resignation before 3 years gives zero', {currency:'KWD',joiningDate:'2024-01-01',endDate:'2026-01-01',basic:260,allowance:0,reason:'resignation'},0),
      run('Saudi 1 year full award', {currency:'SAR',joiningDate:'2025-01-01',endDate:'2026-01-01',basic:3000,allowance:0,reason:'employer'},1500),
      run('Saudi resignation after 2 years receives one-third', {currency:'SAR',joiningDate:'2024-01-01',endDate:'2026-01-01',basic:3000,allowance:0,reason:'resignation'},1000),
      run('UAE below 1 year gives zero', {currency:'AED',joiningDate:'2025-01-01',endDate:'2025-12-31',basic:3000,allowance:1000},0),
      run('UAE 1 year uses basic wage only', {currency:'AED',joiningDate:'2025-01-01',endDate:'2026-01-01',basic:3000,allowance:1000},2100),
      run('Qatar 1 year minimum three weeks basic wage', {currency:'QAR',joiningDate:'2025-01-01',endDate:'2026-01-01',basic:3000,allowance:1000},2100),
      run('Oman 1 year uses basic wage', {currency:'OMR',joiningDate:'2025-01-01',endDate:'2026-01-01',basic:3000,allowance:1000},3000),
      run('Invalid end date is rejected rather than replaced with today', {currency:'KWD',joiningDate:'2025-01-01',endDate:'2026-02-30',basic:260},0,a=>a.reason==='invalid-end-date'&&a.supported===false),
      run('End date before joining date returns zero', {currency:'KWD',joiningDate:'2026-01-01',endDate:'2025-01-01',basic:260},0,a=>a.reason==='end-date-before-joining-date'&&a.amount===0),
      run('Unknown country is not calculated', {currency:'USD',joiningDate:'2025-01-01',endDate:'2026-01-01',basic:260},0,a=>a.reason==='unsupported-country'&&a.supported===false),
      run('Kuwait oil sector resignation exactly 2 years has no statutory gratuity', {currency:'KWD',employmentLaw:'oil-sector',joiningDate:'2024-01-01',endDate:'2026-01-01',basic:300,reason:'resignation'},0),
      run('Kuwait oil sector resignation 3 years receives half gratuity', {currency:'KWD',employmentLaw:'oil-sector',joiningDate:'2023-01-01',endDate:'2026-01-01',basic:300,reason:'resignation'},1800),
      run('Kuwait oil sector resignation exactly 5 years receives three quarters', {currency:'KWD',employmentLaw:'oil-sector',joiningDate:'2021-01-01',endDate:'2026-01-01',basic:300,reason:'resignation'},11250),
      run('Kuwait oil sector resignation exactly 10 years receives full gratuity', {currency:'KWD',employmentLaw:'oil-sector',joiningDate:'2016-01-01',endDate:'2026-01-01',basic:300,reason:'resignation'},52500),
      run('Bahrain pre-March 2024 one year accrues half-month wage', {currency:'BHD',joiningDate:'2023-03-01',endDate:'2024-03-01',basic:3000},1500),
      run('Bahrain post-March 2024 first year accrues half-month wage', {currency:'BHD',joiningDate:'2024-03-01',endDate:'2025-03-01',basic:3000},1500),
      run('Bahrain transition: one legacy year plus one SIO year', {currency:'BHD',joiningDate:'2023-03-01',endDate:'2025-03-01',basic:3000},3000),
      run('Bahrain transition after three legacy years uses full wage rate for later year', {currency:'BHD',joiningDate:'2020-03-01',endDate:'2025-03-01',basic:3000},10500),
      run('One completed service year uses anniversary duration', {currency:'SAR',joiningDate:'2024-02-29',endDate:'2025-02-28',basic:3000},1500)    ];
    return {passed:tests.every(t=>t.passed),tests};
  }
  root.GulfPayrollEngine={version:VERSION,calculateMonth,runSelfTests,sickTierFraction,runSickLeaveTests,calculateAnnualLeave,runAnnualLeaveTests,calculateEndOfService,runEndOfServiceTests};
})(window);
