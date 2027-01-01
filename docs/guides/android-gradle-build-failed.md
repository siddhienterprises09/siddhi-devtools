# Troubleshoot Android Gradle BUILD FAILED Errors

**Search description:** Learn how to investigate Android Gradle BUILD FAILED and task execution errors by checking the first underlying failure, Gradle, Android Gradle Plugin, and JDK compatibility.

An Android Gradle build failure is a summary, not a root cause. The useful clue is usually the first specific error reported before the final `BUILD FAILED` message.

## Common causes

- Gradle and Android Gradle Plugin versions are incompatible.
- The selected JDK does not meet the build tool's requirements.
- A dependency cannot be resolved from configured repositories.
- A plugin or build script contains an invalid configuration.
- A compile task reports a source-code error.

## Troubleshooting steps

1. Re-run the same build task and capture the complete output.
2. Find the first specific error above the final `BUILD FAILED` summary.
3. Record the Gradle wrapper version, Android Gradle Plugin version, and JDK version.
4. Check the official compatibility requirements for those versions.
5. If dependency resolution failed, inspect the exact artifact and repository named in the error.
6. Make one targeted change at a time.
7. Run the same build task again, then run relevant tests.

Do not delete Gradle caches or change multiple toolchain versions as a first response. Preserve the existing project state and investigate the reported cause first.

## Diagnose with DevMate

```bash
npm install -g siddhi-devtools
siddhi doctor --text "Execution failed for task ':app:compileDebugJavaWithJavac'"
```

DevMate provides a pattern-based starting point. It does not replace Gradle's full diagnostic output or confirm that a suggested change will fix the build.

## Before committing

- Review the exact Gradle and JDK changes.
- Preserve local signing files and credentials.
- Run the same build task used by the project.
- Record the verified environment and result.

Related: [DevMate npm package](https://www.npmjs.com/package/siddhi-devtools) · [DevMate repository](https://github.com/siddhienterprises09/siddhi-devtools)
