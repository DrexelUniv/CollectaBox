document.addEventListener("DOMContentLoaded", () => {
    //create pop up window
    let pfpWindow = document.getElementById("pfp-window");
    let usernameWindow = document.getElementById("username-window");

    //create functional buttons
    let changePfpBtn = document.getElementById("change-pfp-btn");
    let changeUsernameBtn = document.getElementById("change-username-btn");

    //close buttons
    let closePfp = document.getElementById("close-pfp");
    let closeUsername = document.getElementById("close-username");

    //open windows when button is pushed
    if (changePfpBtn && pfpWindow) {
        changePfpBtn.addEventListener("click", () => {
            pfpWindow.classList.add("show");
        });
    }

    if (closePfp && pfpWindow) {
        closePfp.addEventListener("click", () => {
            pfpWindow.classList.remove("show");
        });
    }

    if (changeUsernameBtn && usernameWindow) {
        changeUsernameBtn.addEventListener("click", () => {
            usernameWindow.classList.add("show");
        });
    }

    if (closeUsername && usernameWindow) {
        closeUsername.addEventListener("click", () => {
            usernameWindow.classList.remove("show");
        });
    }

    //update and save new username 

    let submitUsername = document.getElementById("submit-username");
    let usernameMsg = document.getElementById("username-msg");
   

    if (submitUsername) {
        submitUsername.addEventListener("click", () => {
            let newUser = document.getElementById("new-user").value;
            let confirmUser = document.getElementById("confirm-user").value;
            
            //make sure both username entries match    
            if (newUser !== confirmUser) {
                if (usernameMsg) usernameMsg.textContent = "Username MUST match";
                return;
            }

            //make sure new user is not the same as curr username

            if (!newUser) {
               if (usernameMsg) usernameMsg.textContent = "Please enter new username";
                return;
            }

            fetch("/api/settings/username", {
             method: "POST",
             headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ newUsername: newUser, confirmUsername: confirmUser })
            })
                .then(function (res) {
                    return res.json().then(function (data) {
                        return { ok: res.ok, data: data };
                    });
                })
                .then(function (result) {
                    if (!result.ok) {
                        if (usernameMsg) usernameMsg.textContent = result.data.message || "Could not update username";
                        return;
                    }
                    alert(result.data.message || "Username updated!");
                    window.location.reload();
                })
                .catch(function (err) {
                    console.error(err);
                    if (usernameMsg) usernameMsg.textContent = "Server error";
                });
        });

    }

    //preview new profile and upload

    let submitPfp = document.getElementById("submit-pfp");
    let pfpFile = document.getElementById("pfp-file");
    let pfpPreview = document.getElementById("pfp-preview");
    //for any errors
    let pfpMsg = document.getElementById("pfp-msg");

    // pfp preview
    if (pfpFile && pfpPreview) {
        pfpFile.addEventListener("change", () => {
            let file = pfpFile.files[0];
            if (file) {
                let reader = new FileReader();
                reader.onload = (e) => {
                    pfpPreview.style.backgroundImage = `url(${e.target.result})`;
                    pfpPreview.style.backgroundSize = "cover";
                    pfpPreview.style.backgroundPosition = "center";
                    pfpPreview.textContent = "";
                };
                reader.readAsDataURL(file);
            }
        });
    }

    if (submitPfp && pfpFile) {
        submitPfp.addEventListener("click", () => {
            if (pfpMsg) pfpMsg.textContent = "";
            let file = pfpFile.files[0];

            if (!file) {
                if (pfpMsg) pfpMsg.textContent = "Please select an image first";
                return;
            }

            let formData = new FormData();
            formData.append("profile_pic", file);

            fetch("/api/settings/pfp", {
                method: "POST",
                body: formData
            })
                .then((res) => {
                    return res.json().then((data) => {
                        return { ok: res.ok, data: data };
                    });
                })
                .then((result) => {
                    if (!result.ok) {
                        if (pfpMsg) pfpMsg.textContent = result.data.message || "Could not upload image";
                        return;
                    }
                    alert(result.data.message || "Profile picture updated!");
                    window.location.reload();
                })
                .catch((err) => {
                    console.error(err);
                    if (pfpMsg) pfpMsg.textContent = "Server error";
                });
        });
    }
});
