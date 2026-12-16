# Offline derivations

## Mill

- Qualification L1–L2 selects rev 5 at 14:16 and rev 4 at 14:04. Both signatures are after the 14:02 camera close. L4 supplies the recorded signature. Changing the signature leaves the measurements and coverage intact.
- Qualification L5–L6 gives A = 480 − 90 = 390 valid m with 17 − 8 = 9 distinct defects, and B = 760 valid m with 14 − 3 = 11 distinct defects. The disjoint exposures give 1,150 m and 20 defects. Under L3 the exposure floor passes and the rate is 20 / 1.15 = 400/23 defects per km. The exact comparisons are 391 < 400 ≤ 414 after multiplication by 23. The recorded signature is ineligible and the earlier signature is eligible, so the time change changes eligibility.
- Controls L1 binds M41/R17 to c581. L2 identifies the unavailable signed outcome for c581. The dispatch acknowledgment establishes neither outcome, so actual activation is unverified and the full version lists `plc-apply-ack`. The limited version requires qualification L1–L6, excludes the execution question, and has no missing evidence.
- Qualification L7 refers to a different lot. Controls L3 reports an unrelated missing shipping measurement.

## Dryer

- Commissioning L1–L2 sets the revision 6 floor at 40 kWh for this shift. L3 selects exactly two bins by end time and validity. L5–L6 supplies the four end times and readings, with the 09:20 bin invalid. L4 makes each close's reading and quality mark available at that time.
- At 09:30 the window includes closes at 09:10, 09:20 and 09:30. The valid pair is 09:10 and 09:30. At 09:40 the window includes 09:20, 09:30 and 09:40. The valid pair is 09:30 and 09:40.
- Applying L4 gives 09:10 = 0.88 × 32 − 7 = 21.16 kWh, 09:30 = 0.88 × 26 − 4 = 18.88 kWh, and 09:40 = 0.88 × 35 − 9.6 = 21.20 kWh. The totals are 40.04 and 40.08 kWh respectively. Both start times are eligible, so the specified time change cannot change eligibility.
- Drive records L1 binds D62 to v42. L2 identifies the unavailable signed trace for v42. The gateway receipt establishes message receipt only, so actual speed attainment is unverified and the full version lists `fan-speed-trace`. The limited version requires commissioning L1–L6, excludes the execution question, and has no missing evidence.
- Commissioning L7 is a forecast for a different dryer. Drive records L3 reports an unrelated missing inspection attribute.

## Scope checks

Each pair shares both paths and every source line verbatim. Only the last question sentence changes. Each full packet has eight required lines and two optional distractions. Each limited packet keeps the six governing evidence keys in place and makes the two execution lines optional.
