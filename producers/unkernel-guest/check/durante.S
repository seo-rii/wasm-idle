/* Count each REP once. Its requested bytes are a separate counter. */
	.text
	.globl _start
_start:
	/* 10 instructions before the read loop, including both sides of
	   QEMU's 16-element REP fast path. */
	cld
	lea buffer(%rip), %rdi
	xor %eax, %eax
	mov $17, %ecx
	rep stosq
	lea buffer(%rip), %rsi
	mov $3, %ecx
	rep movsq
	mov $123, %r8d		/* App exit code for empty input. */
	mov $1, %edx

.Lread:
	/* 6 instructions per byte and once at EOF. */
	xor %eax, %eax
	xor %edi, %edi
	lea buffer(%rip), %rsi
	syscall
	test %eax, %eax
	jle .Lexit

	/* 12 instructions. Fill as many bytes as the input byte specifies,
	   then copy at the fast path threshold and echo the first byte. */
	movzbl (%rsi), %eax
	lea 16(%rsi), %rdi
	mov %eax, %ecx
	rep stosb
	mov $16, %ecx
	rep movsb
	lea -16(%rdi), %rsi
	mov $1, %eax
	mov $1, %edi
	syscall
	xor %r8d, %r8d
	jmp .Lread

.Lexit:
	/* 3 instructions. */
	mov %r8d, %edi
	mov $60, %eax
	syscall

	/* Alternate entry points for runs that never read or write. */
	.globl spin
spin:
	jmp spin

	.globl fork_spin
fork_spin:
	mov $57, %eax		/* fork */
	syscall
	test %rax, %rax
	js trap
	jnz .Lparent
	mov $24, %eax		/* sched_yield if the child ran first */
	syscall
	jmp spin

.Lparent:
	mov $34, %eax		/* pause */
	syscall
	jmp .Lparent

	.globl self_kill
self_kill:
	mov $39, %eax		/* getpid */
	syscall
	mov %eax, %edi
	mov $9, %esi
	mov $62, %eax		/* kill(getpid(), SIGKILL) */
	syscall

	.globl trap
trap:
	ud2

	.globl repeat
repeat:
	/* A backwards REP spans several blocks. The address-size override
	   then selects only the low 32 bits of RCX. */
	std
	lea buffer+131073(%rip), %rdi
	mov $131074, %ecx
	xor %eax, %eax
	rep stosb
	cld
	lea buffer(%rip), %rdi
	movabs $0x100000003, %rcx
	addr32 rep stosw
	mov $60, %eax
	xor %edi, %edi
	syscall

	.bss
	.balign 16
buffer:
	.skip 131074
	.section .note.GNU-stack,"",@progbits
