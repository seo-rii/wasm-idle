// Exercise zone files, POSIX rules and both sides of a daylight saving transition.
//
// SPDX-License-Identifier: MIT
#include <cstdio>
#include <cstdlib>
#include <ctime>

static bool check(const char *zone, std::time_t when) {
	if (setenv("TZ", zone, 1) != 0) return false;
	tzset();
	std::tm local{};
	char buffer[80];
	if (!localtime_r(&when, &local)) return false;
	if (!std::strftime(buffer, sizeof buffer, "%F %T %z %Z", &local)) return false;
	std::printf("%s %s %d\n", zone, buffer, local.tm_isdst);
	return true;
}

int main() {
	return !(check("Asia/Seoul", 0) && check("Asia/Tokyo", 1704067200) &&
	         check("Europe/London", 1719792000) && check("America/New_York", 1710053999) &&
	         check("America/New_York", 1710054000) && check("Etc/UTC", 0) && check("KST-9", 0));
}
