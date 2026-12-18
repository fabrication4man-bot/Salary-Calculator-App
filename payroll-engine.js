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
      check('one holiday OT hour',{ '2026-1-1':{status:'holiday',hours:1}},11.875)
    ];
    return {passed:tests.every(t=>t.passed),tests};
  }
  root.GulfPayrollEngine={version:VERSION,calculateMonth,runSelfTests};
})(window);
