// Categories, departments and job titles for the tests. Invented names; nothing real.
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [CEO, EXEC, MGT, STAFF, CON] = [1, 2, 3, 4, 5].map(id);
const GROUP = id(10);
const DEPTS = { Engineering: id(20), 'Music Production': id(21), 'Closed Department': id(22) };
const TITLES = { 'Chief Executive Officer': id(30), 'Executive Director': id(31), 'General Manager': id(32), 'Software Engineer': id(33), 'Hidden Role': id(34), 'Project Manager': id(35), 'Team Lead': id(36), 'External Consultant': id(37), 'Sound Engineer': id(38) };
const HOLDER = { 'Chief Executive Officer': CEO, 'Executive Director': EXEC, 'General Manager': MGT, 'External Consultant': CON };

const corporateSeed = () => ({
  id_categories: [
    { id: CEO, code: 'CEO', name: 'CEO ID', field_set: 'executive', classifications: ['Chief Executive'], restricted: true, can_sign: true, sort_order: 1 },
    { id: EXEC, code: 'EXEC', name: 'Executive ID', field_set: 'executive', classifications: ['Executive Director', 'Executive Officer'], restricted: true, can_sign: true, sort_order: 2 },
    { id: MGT, code: 'MGT', name: 'Management ID', field_set: 'management', classifications: ['Director', 'General Manager'], sort_order: 3 },
    { id: STAFF, code: 'STF', name: 'Staff ID', sort_order: 4 },
    { id: CON, code: 'CON', name: 'Contractor ID', field_set: 'contractor', classifications: ['Freelancer', 'External Consultant'], default_validity_months: 6, max_validity_months: 12, can_head_department: false, sort_order: 5 }
  ],
  department_groups: [{ id: GROUP, name: 'Test Group' }],
  departments: Object.entries(DEPTS).map(([name, d]) => ({ id: d, group_id: GROUP, name, is_active: name !== 'Closed Department' })),
  job_titles: Object.entries(TITLES).map(([title, t]) => ({ id: t, title, category_id: HOLDER[title] || STAFF, department_id: title === 'Sound Engineer' ? DEPTS['Music Production'] : null })),
  id_card_settings: [{ id: 1 }],
  announcement_settings: [{ id: 1 }]
});
module.exports = { corporateSeed, CEO, EXEC, MGT, STAFF, CON, GROUP, DEPTS, TITLES };
