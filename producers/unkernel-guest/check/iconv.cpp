// The static program and the guest gconv modules must use compatible glibc versions.
// Compile this fixture with the Aonohako GCC bundle.
//
// SPDX-License-Identifier: MIT
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <iconv.h>
#include <string>

static void convert(const char *from, const char *to, std::string input, size_t capacity = 32) {
	iconv_t cd = iconv_open(to, from);
	if (cd == (iconv_t)-1) {
		std::perror("iconv_open");
		std::exit(1);
	}
	char output[32], *out = output, *in = input.data();
	size_t left = input.size();
	if (iconv(cd, &in, &left, &out, &capacity) == (size_t)-1) {
		std::printf("errno=%d left=%zu", errno, left);
	} else {
		for (auto p = output; p != out; ++p) std::printf("%02x", (unsigned char)*p);
	}
	std::putchar('\n');
	iconv_close(cd);
}

int main() {
	convert("EUC-KR", "UTF-8", "\xc7\xd1\xb1\xdb");
	convert("UTF-8", "CP949", "갂");
	convert("UTF-8", "EUC-KR", "갂");
	convert("UTF-8", "UTF-16LE", "A😀한");
	convert("UTF-8", "UTF-32LE", "😀");
	convert("ISO-8859-1", "UTF-8", "\xf8");
	convert("UTF-8", "CP949", "\xdc");
	convert("UTF-8", "CP949", "한글", 1);
}
