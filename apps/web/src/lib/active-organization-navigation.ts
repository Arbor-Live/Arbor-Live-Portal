export function goToDashboardAfterOrganizationSwitch() {
  // A full load (not router.push) re-runs the dashboard's server components
  // under the new active organization and drops any page it can't open.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.href = "/dashboard";
}
