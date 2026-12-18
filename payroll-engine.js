/* Gulf Payroll Engine — calculation core. UI and local-storage schemas are intentionally untouched. */
(function(root){
  'use strict';
  const VERSION='1.0.0';
  function calculateMonth(input){
    const cfg=input.cfg||{}, db=input.db||{}, year=Number(input.year), month=Number(input.month);
    const totalDays=new Date(year,month+1,0).getDate();
    const basic=Math.max(0,Number(cfg.basic)||0), allowance=Math.max(0,Number(cfg.allow)||0);
    const currency=cfg.currency||'KWD', dailyRate=basic/26, hourlyRate=dailyRate/8;
    let presentDays=0,absentDays=0,fridayDays=0,sickDays=0,holidayDays=0;
    let normalOT=0,fridayOT=0,holidayOT=0,sickDeduction=0,sickEarned=0,hasEntries=false;
    const rows=[];
    for(let day=1;day<=totalDays;day++){
      const key=year+'-'+(month+1)+'-'+day;
      const record=db[key]||{status:(input.defaultStatus?input.defaultStatus(year,month,day):'none'),hours:0};
      const status=record.status||'none';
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
        sickDeduction+=sickDaily*(1-fraction);
        sickEarned+=sickDaily*fraction;
      }
      const labels={present:'Present',absent:'Absent',friday:'Friday Duty',holiday:'Holiday Duty',sick:'Sick Leave',none:'Blank / Not Marked'};
      rows.push({day,status:labels[status]||status,hours:hours>0?hours+' h':'—'});
    }
    const normalOTPay=normalOT*hourlyRate*1.25;
    const fridayOTPay=fridayOT*hourlyRate*1.5;
    const holidayOTPay=holidayOT*hourlyRate*2;
    const dutyDays=presentDays+holidayDays;
    const earnedAllowance=allowance/26*dutyDays;
    const net=hasEntries?Math.max(0,dutyDays*dailyRate+sickEarned+earnedAllowance+normalOTPay+fridayOTPay+holidayOTPay):0;
    return {version:VERSION,year,month,totalDays,currency,dailyRate,hourlyRate,presentDays,absentDays,fridayDays,sickDays,holidayDays,normalOT,fridayOT,holidayOT,normalOTPay,fridayOTPay,holidayOTPay,sickDeduction,sickEarned,earnedAllowance,dutyDays,hasEntries,net,rows};
  }
  function runSelfTests(){
    const cfg={basic:260,allow:0,currency:'KWD'};
    const check=(name,db,expected)=>{const r=calculateMonth({cfg,db,year:2026,month:0,getSickFractionForKey:()=>1});return {name,passed:Math.abs(r.net-expected)<1e-9,actual:r.net,expected};};
    const tests=[
      check('one present day',{ '2026-1-1':{status:'present',hours:0}},10),
      check('one normal OT hour',{ '2026-1-1':{status:'present',hours:1}},11.5625),
      check('one Friday OT hour',{ '2026-1-1':{status:'friday',hours:1}},1.875),
      check('one holiday OT hour',{ '2026-1-1':{status:'holiday',hours:1}},12.5)
    ];
    return {passed:tests.every(t=>t.passed),tests};
  }

  function parseISODate(value){
    if(!/^\\d{4}-\\d{2}-\\d{2}$/.test(String(value||'')))return null;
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
  function calculateAnnualLeave(input){
    const country=input.currency||'KWD',join=parseISODate(input.joiningDate),asOf=parseISODate(input.asOf)||new Date();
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
        if(country==='KWD'&&months<6){eligible=false;reason='six-month-service-threshold';}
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
      {name:'Kuwait oil monthly after 5 years starts 40-day tier',input:{currency:'KWD',employmentLaw:'oil-sector',oilPayBasis:'monthly',joiningDate:'2020-01-01',asOf:'2025-01-01'},expected:150},
      {name:'Kuwait before 6 months unavailable',input:{currency:'KWD',joiningDate:'2026-01-01',asOf:'2026-06-30'},expected:0},
      {name:'Kuwait after 9 months accrues',input:{currency:'KWD',joiningDate:'2026-01-01',asOf:'2026-07-01'},expected:14.79},
      {name:'UAE before 6 months unavailable',input:{currency:'AED',joiningDate:'2026-01-01',asOf:'2026-06-30'},expected:0},
      {name:'UAE 8 completed months',input:{currency:'AED',joiningDate:'2026-01-01',asOf:'2026-09-01'},expected:16},
      {name:'Qatar before 1 year unavailable',input:{currency:'QAR',joiningDate:'2025-01-01',asOf:'2025-12-31'},expected:0},
      {name:'Qatar at 1 year eligible',input:{currency:'QAR',joiningDate:'2025-01-01',asOf:'2026-01-01'},expected:21},
      {name:'Oman before 6 months unavailable',input:{currency:'OMR',joiningDate:'2026-01-01',asOf:'2026-06-30'},expected:0},
      {name:'Bahrain proportional first year',input:{currency:'BHD',joiningDate:'2026-01-01',asOf:'2026-07-01'},expected:14.88}
    ].map(t=>{const result=calculateAnnualLeave(t.input);return {name:t.name,passed:result.available===t.expected,actual:result.available,expected:t.expected};});
    return {passed:tests.every(t=>t.passed),tests};
  }

  root.GulfPayrollEngine={version:VERSION,calculateMonth,runSelfTests,calculateAnnualLeave,runAnnualLeaveTests};
})(window);
