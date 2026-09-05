use trymon_kernel_rust::*;

#[test]
fn test_echo_redirection() {
    let mut config = KernelConfig::default();
    let mut kernel = TrymonKernel::new(config);
    kernel.init().unwrap();
    kernel.shell.handle_input("echo \"a\" > /test.txt", &mut kernel.vfs, &mut kernel.processes, &kernel.loader);
    kernel.shell.handle_input("echo \"a\" > /test.txt", &mut kernel.vfs, &mut kernel.processes, &kernel.loader);
    kernel.shell.handle_input("echo \"a\" > test.txt", &mut kernel.vfs, &mut kernel.processes, &kernel.loader);
    kernel.shell.handle_input("echo \"a\" > test.txt", &mut kernel.vfs, &mut kernel.processes, &kernel.loader);
    kernel.shell.handle_input("echo \"a\" >> test.txt", &mut kernel.vfs, &mut kernel.processes, &kernel.loader);
    kernel.shell.handle_input("echo \"a\" >> test.txt", &mut kernel.vfs, &mut kernel.processes, &kernel.loader);
    println!("SUCCESS");
}
